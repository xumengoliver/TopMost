//go:build windows

package main

import (
	"fmt"
	"image"
	"unsafe"

	"golang.org/x/sys/windows"

	"topmost/helper/internal/protocol"
)

// Window icon extraction for Windows.
//
// Icon source priority (docs/helper-protocol.md §1 `icon`):
//  1. WM_GETICON with ICON_BIG (ICON_SMALL2 / ICON_SMALL as additional tries,
//     many applications only register a small icon),
//  2. the window class icon via GetClassLongPtrW(GCLP_HICON / GCLP_HICONSM),
//  3. the executable icon via SHGetFileInfoW(SHGFI_ICON | SHGFI_LARGEICON).
//
// The HICON is converted to a 32bpp top-down DIB (BGRA with alpha) using
// GetIconInfo + GetObject + GetDIBits; icons without an alpha channel are
// treated as fully opaque. Non-square / oversized icons are aspect-fit into the
// requested square canvas by composeIconPNG.
const (
	wmGetIcon  = 0x007F
	iconSmall  = 0
	iconBig    = 1
	iconSmall2 = 2

	gclpHIcon   = uint32(0xFFFFFFF2) // GCLP_HICON  == -14
	gclpHIconSm = uint32(0xFFFFFFDE) // GCLP_HICONSM == -34

	shgfiIcon      = 0x00000100
	shgfiLargeIcon = 0x00000000

	biRGB        = 0
	dibRGBColors = 0
	diNormal     = 0x00000003

	// iconMessageTimeout bounds the WM_GETICON round trip so an unresponsive
	// application cannot block the helper (protocol requires <= ~200ms).
	iconMessageTimeout = 100 // milliseconds
	// iconMaxDimension rejects absurd bitmap dimensions from corrupt handles;
	// 1024 keeps the GDI conversion well under the protocol's ~200ms budget.
	iconMaxDimension = 1024
)

const (
	smtoBlock       = 0x0001
	smtoAbortIfHung = 0x0002
)

var (
	gdi32   = windows.NewLazySystemDLL("gdi32.dll")
	shell32 = windows.NewLazySystemDLL("shell32.dll")

	procSendMessageTimeoutW = user32.NewProc("SendMessageTimeoutW")
	procGetIconInfo         = user32.NewProc("GetIconInfo")
	procDestroyIcon         = user32.NewProc("DestroyIcon")
	procGetClassLongPtrW    = user32.NewProc("GetClassLongPtrW")
	procGetClassLongW       = user32.NewProc("GetClassLongW")
	procDrawIconEx          = user32.NewProc("DrawIconEx")

	procGetObjectW         = gdi32.NewProc("GetObjectW")
	procCreateCompatibleDC = gdi32.NewProc("CreateCompatibleDC")
	procDeleteDC           = gdi32.NewProc("DeleteDC")
	procGetDIBits          = gdi32.NewProc("GetDIBits")
	procCreateDIBSection   = gdi32.NewProc("CreateDIBSection")
	procSelectObject       = gdi32.NewProc("SelectObject")
	procDeleteObject       = gdi32.NewProc("DeleteObject")

	procSHGetFileInfoW = shell32.NewProc("SHGetFileInfoW")
)

// Win32 structures. Field order and pointer sizes follow the Windows SDK
// definitions so they can be passed to the API by pointer.
type bitmap struct {
	bmType       int32
	bmWidth      int32
	bmHeight     int32
	bmWidthBytes int32
	bmPlanes     uint16
	bmBitsPixel  uint16
	bmBits       uintptr
}

type iconInfo struct {
	fIcon    int32
	xHotspot uint32
	yHotspot uint32
	hbmMask  uintptr
	hbmColor uintptr
}

type bitmapInfoHeader struct {
	biSize          uint32
	biWidth         int32
	biHeight        int32
	biPlanes        uint16
	biBitCount      uint16
	biCompression   uint32
	biSizeImage     uint32
	biXPelsPerMeter int32
	biYPelsPerMeter int32
	biClrUsed       uint32
	biClrImportant  uint32
}

type bitmapInfo struct {
	bmiHeader bitmapInfoHeader
	bmiColors [1]uint32
}

type shFileInfo struct {
	hIcon         uintptr
	iIcon         int32
	dwAttributes  uint32
	szDisplayName [260]uint16
	szTypeName    [80]uint16
}

// iconCandidate is one icon handle found for a window. owned handles (from
// SHGetFileInfoW) must be destroyed by the caller; window / class icons are
// owned by the system.
type iconCandidate struct {
	handle uintptr
	owned  bool
}

func (b *windowsBackend) Icon(id string, size int) ([]byte, error) {
	hwnd, err := parseWindowsWindowID(id)
	if err != nil {
		return nil, newHelperError(protocol.CodeInvalidParams, err.Error())
	}
	if !isWindow(hwnd) {
		return nil, newHelperError(protocol.CodeWindowNotFound, fmt.Sprintf("window %s does not exist", id))
	}
	size = protocol.NormalizeIconSize(size)

	for _, candidate := range windowIconCandidates(hwnd) {
		img, err := hiconToNRGBA(candidate.handle)
		if candidate.owned {
			procDestroyIcon.Call(candidate.handle)
		}
		if err != nil {
			continue
		}
		png, err := composeIconPNG(img, size)
		if err != nil {
			continue
		}
		return png, nil
	}
	return nil, newHelperError(protocol.CodeIconUnavailable,
		fmt.Sprintf("window %s has no usable icon", id))
}

// windowIconCandidates returns the plausible HICONs for a window in priority
// order, de-duplicated by handle.
func windowIconCandidates(hwnd uintptr) []iconCandidate {
	seen := make(map[uintptr]struct{}, 6)
	candidates := make([]iconCandidate, 0, 6)
	add := func(handle uintptr, owned bool) {
		if handle == 0 {
			return
		}
		if _, ok := seen[handle]; ok {
			return
		}
		seen[handle] = struct{}{}
		candidates = append(candidates, iconCandidate{handle: handle, owned: owned})
	}

	for _, which := range []uintptr{iconBig, iconSmall2, iconSmall} {
		add(messageIcon(hwnd, which), false)
	}
	add(getClassLongPtr(hwnd, gclpHIcon), false)
	add(getClassLongPtr(hwnd, gclpHIconSm), false)
	if path := windowExecutablePath(hwnd); path != "" {
		if handle, ok := shellFileIcon(path); ok {
			add(handle, true)
		}
	}
	return candidates
}

// messageIcon sends WM_GETICON with a timeout so a hung application cannot
// block the helper.
func messageIcon(hwnd, which uintptr) uintptr {
	var result uintptr
	ret, _, _ := procSendMessageTimeoutW.Call(
		hwnd,
		wmGetIcon,
		which,
		0,
		smtoAbortIfHung|smtoBlock,
		iconMessageTimeout,
		uintptr(unsafe.Pointer(&result)),
	)
	if ret == 0 {
		return 0
	}
	return result
}

// getClassLongPtr reads GCLP_HICON / GCLP_HICONSM. GetClassLongPtrW is only
// exported on 64-bit Windows; fall back to GetClassLongW on 32-bit.
func getClassLongPtr(hwnd uintptr, index uint32) uintptr {
	if err := procGetClassLongPtrW.Find(); err == nil {
		value, _, _ := procGetClassLongPtrW.Call(hwnd, uintptr(index))
		return value
	}
	value, _, _ := procGetClassLongW.Call(hwnd, uintptr(index))
	return uintptr(uint32(value))
}

// shellFileIcon loads the executable's large shell icon. The returned handle is
// owned by the caller and must be released with DestroyIcon.
func shellFileIcon(path string) (uintptr, bool) {
	pathPtr, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return 0, false
	}
	var info shFileInfo
	ret, _, _ := procSHGetFileInfoW.Call(
		uintptr(unsafe.Pointer(pathPtr)),
		0,
		uintptr(unsafe.Pointer(&info)),
		unsafe.Sizeof(info),
		shgfiIcon|shgfiLargeIcon,
	)
	if ret == 0 || info.hIcon == 0 {
		return 0, false
	}
	return info.hIcon, true
}

// windowExecutablePath resolves the executable path of the window's process;
// it is used for the SHGetFileInfoW fallback.
func windowExecutablePath(hwnd uintptr) string {
	var pid uint32
	if _, err := windows.GetWindowThreadProcessId(windows.HWND(hwnd), &pid); err != nil || pid == 0 {
		return ""
	}
	return processImagePath(pid)
}

// hiconToNRGBA converts an HICON to a non-premultiplied RGBA image.
func hiconToNRGBA(icon uintptr) (*image.NRGBA, error) {
	if icon == 0 {
		return nil, fmt.Errorf("nil icon handle")
	}
	var info iconInfo
	if ret, _, _ := procGetIconInfo.Call(icon, uintptr(unsafe.Pointer(&info))); ret == 0 {
		return nil, fmt.Errorf("GetIconInfo failed")
	}
	defer func() {
		if info.hbmMask != 0 {
			procDeleteObject.Call(info.hbmMask)
		}
		if info.hbmColor != 0 {
			procDeleteObject.Call(info.hbmColor)
		}
	}()

	width, height := 0, 0
	if info.hbmColor != 0 {
		var bm bitmap
		if ret, _, _ := procGetObjectW.Call(info.hbmColor, unsafe.Sizeof(bm), uintptr(unsafe.Pointer(&bm))); ret != 0 {
			width, height = int(bm.bmWidth), int(bm.bmHeight)
		}
	}
	if width <= 0 || height <= 0 {
		// Monochrome icons only carry an AND mask whose bitmap is twice as tall
		// as the icon (AND mask + XOR mask stacked).
		var bm bitmap
		if info.hbmMask == 0 {
			return nil, fmt.Errorf("icon has neither color nor mask bitmap")
		}
		if ret, _, _ := procGetObjectW.Call(info.hbmMask, unsafe.Sizeof(bm), uintptr(unsafe.Pointer(&bm))); ret == 0 {
			return nil, fmt.Errorf("GetObject(mask) failed")
		}
		width, height = int(bm.bmWidth), int(bm.bmHeight)/2
	}
	if width <= 0 || height <= 0 || width > iconMaxDimension || height > iconMaxDimension {
		return nil, fmt.Errorf("unexpected icon bitmap size %dx%d", width, height)
	}

	if img, err := colorBitmapToNRGBA(info.hbmColor, width, height); err == nil {
		return img, nil
	}
	return drawIconToNRGBA(icon, width, height)
}

// colorBitmapToNRGBA reads a GDI color bitmap into an NRGBA image through
// GetDIBits (32bpp top-down BGRA).
func colorBitmapToNRGBA(hbm uintptr, width, height int) (*image.NRGBA, error) {
	if hbm == 0 {
		return nil, fmt.Errorf("icon has no color bitmap")
	}
	hdc, err := createCompatibleDC()
	if err != nil {
		return nil, err
	}
	defer procDeleteDC.Call(hdc)

	info := bitmapInfo{}
	info.bmiHeader.biSize = uint32(unsafe.Sizeof(bitmapInfoHeader{}))
	info.bmiHeader.biWidth = int32(width)
	info.bmiHeader.biHeight = int32(-height) // negative height: top-down rows
	info.bmiHeader.biPlanes = 1
	info.bmiHeader.biBitCount = 32
	info.bmiHeader.biCompression = biRGB

	pixels := make([]byte, width*height*4)
	lines, _, _ := procGetDIBits.Call(
		hdc,
		hbm,
		0,
		uintptr(height),
		uintptr(unsafe.Pointer(&pixels[0])),
		uintptr(unsafe.Pointer(&info)),
		dibRGBColors,
	)
	if lines == 0 {
		return nil, fmt.Errorf("GetDIBits failed")
	}
	return bgraPixelsToNRGBA(pixels, width, height), nil
}

// drawIconToNRGBA is the fallback for icons without a usable color bitmap
// (monochrome icons): draw the icon into a 32bpp DIB section with DrawIconEx.
func drawIconToNRGBA(icon uintptr, width, height int) (*image.NRGBA, error) {
	header := bitmapInfoHeader{
		biSize:        uint32(unsafe.Sizeof(bitmapInfoHeader{})),
		biWidth:       int32(width),
		biHeight:      int32(-height),
		biPlanes:      1,
		biBitCount:    32,
		biCompression: biRGB,
	}
	var bits unsafe.Pointer
	hbm, _, _ := procCreateDIBSection.Call(
		0,
		uintptr(unsafe.Pointer(&header)),
		dibRGBColors,
		uintptr(unsafe.Pointer(&bits)),
		0,
		0,
	)
	if hbm == 0 || bits == nil {
		return nil, fmt.Errorf("CreateDIBSection failed")
	}
	defer procDeleteObject.Call(hbm)

	hdc, err := createCompatibleDC()
	if err != nil {
		return nil, err
	}
	defer procDeleteDC.Call(hdc)

	previous, _, _ := procSelectObject.Call(hdc, hbm)
	if previous == 0 {
		return nil, fmt.Errorf("SelectObject failed")
	}
	defer procSelectObject.Call(hdc, previous)

	if ret, _, _ := procDrawIconEx.Call(hdc, 0, 0, icon, uintptr(width), uintptr(height), 0, 0, diNormal); ret == 0 {
		return nil, fmt.Errorf("DrawIconEx failed")
	}
	source := unsafe.Slice((*byte)(bits), width*height*4)
	pixels := make([]byte, len(source))
	copy(pixels, source)
	return bgraPixelsToNRGBA(pixels, width, height), nil
}

func createCompatibleDC() (uintptr, error) {
	hdc, _, _ := procCreateCompatibleDC.Call(0)
	if hdc == 0 {
		return 0, fmt.Errorf("CreateCompatibleDC failed")
	}
	return hdc, nil
}

// bgraPixelsToNRGBA converts top-down BGRA bytes to NRGBA. Icons without any
// alpha information (all alpha bytes zero, typical for legacy icons) are made
// fully opaque as required by the protocol.
func bgraPixelsToNRGBA(pixels []byte, width, height int) *image.NRGBA {
	img := image.NewNRGBA(image.Rect(0, 0, width, height))
	anyAlpha := false
	for index := 0; index < width*height; index++ {
		offset := index * 4
		alpha := pixels[offset+3]
		if alpha != 0 {
			anyAlpha = true
		}
		img.Pix[offset+0] = pixels[offset+2] // R
		img.Pix[offset+1] = pixels[offset+1] // G
		img.Pix[offset+2] = pixels[offset+0] // B
		img.Pix[offset+3] = alpha
	}
	if !anyAlpha {
		for index := 3; index < len(img.Pix); index += 4 {
			img.Pix[index] = 0xff
		}
	}
	return img
}
