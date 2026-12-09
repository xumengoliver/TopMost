package main

import (
	"bytes"
	"fmt"
	"image"
	"image/png"
	"math"

	"topmost/helper/internal/protocol"
)

// composeIconPNG renders src aspect-fit and centered into a transparent
// size×size RGBA canvas and encodes the result as a PNG. The PNG is square and
// its edge length is the normalized icon size (see protocol.NormalizeIconSize).
func composeIconPNG(src *image.NRGBA, size int) ([]byte, error) {
	size = protocol.NormalizeIconSize(size)
	if src == nil || src.Rect.Dx() <= 0 || src.Rect.Dy() <= 0 {
		return nil, fmt.Errorf("empty icon source")
	}

	srcWidth, srcHeight := src.Rect.Dx(), src.Rect.Dy()
	scale := math.Min(float64(size)/float64(srcWidth), float64(size)/float64(srcHeight))
	width := int(math.Round(float64(srcWidth) * scale))
	height := int(math.Round(float64(srcHeight) * scale))
	if width < 1 {
		width = 1
	}
	if height < 1 {
		height = 1
	}
	if width > size {
		width = size
	}
	if height > size {
		height = size
	}

	scaled := resizeBilinearNRGBA(src, width, height)
	canvas := image.NewNRGBA(image.Rect(0, 0, size, size))
	offsetX := (size - width) / 2
	offsetY := (size - height) / 2
	for y := 0; y < height; y++ {
		srcRow := scaled.Pix[y*scaled.Stride : y*scaled.Stride+width*4]
		dstStart := (y+offsetY)*canvas.Stride + offsetX*4
		copy(canvas.Pix[dstStart:dstStart+width*4], srcRow)
	}

	var buf bytes.Buffer
	encoder := png.Encoder{CompressionLevel: png.BestCompression}
	if err := encoder.Encode(&buf, canvas); err != nil {
		return nil, fmt.Errorf("encode icon png: %w", err)
	}
	return buf.Bytes(), nil
}

// resizeBilinearNRGBA scales src to width×height using bilinear interpolation
// on premultiplied alpha so transparent edges do not bleed dark fringes.
func resizeBilinearNRGBA(src *image.NRGBA, width, height int) *image.NRGBA {
	dst := image.NewNRGBA(image.Rect(0, 0, width, height))
	srcWidth, srcHeight := src.Rect.Dx(), src.Rect.Dy()
	if width <= 0 || height <= 0 || srcWidth <= 0 || srcHeight <= 0 {
		return dst
	}

	for y := 0; y < height; y++ {
		srcY := (float64(y)+0.5)*float64(srcHeight)/float64(height) - 0.5
		y0 := int(math.Floor(srcY))
		fy := srcY - float64(y0)
		y1 := y0 + 1
		switch {
		case y0 < 0:
			y0, y1, fy = 0, 0, 0
		case y1 >= srcHeight:
			y0, y1, fy = srcHeight-1, srcHeight-1, 0
		}

		for x := 0; x < width; x++ {
			srcX := (float64(x)+0.5)*float64(srcWidth)/float64(width) - 0.5
			x0 := int(math.Floor(srcX))
			fx := srcX - float64(x0)
			x1 := x0 + 1
			switch {
			case x0 < 0:
				x0, x1, fx = 0, 0, 0
			case x1 >= srcWidth:
				x0, x1, fx = srcWidth-1, srcWidth-1, 0
			}

			r00, g00, b00, a00 := premultipliedSample(src, x0, y0)
			r10, g10, b10, a10 := premultipliedSample(src, x1, y0)
			r01, g01, b01, a01 := premultipliedSample(src, x0, y1)
			r11, g11, b11, a11 := premultipliedSample(src, x1, y1)

			r := lerp(lerp(r00, r10, fx), lerp(r01, r11, fx), fy)
			g := lerp(lerp(g00, g10, fx), lerp(g01, g11, fx), fy)
			b := lerp(lerp(b00, b10, fx), lerp(b01, b11, fx), fy)
			a := lerp(lerp(a00, a10, fx), lerp(a01, a11, fx), fy)

			pixel := dst.Pix[y*dst.Stride+x*4:]
			if a <= 0 {
				pixel[0], pixel[1], pixel[2], pixel[3] = 0, 0, 0, 0
				continue
			}
			pixel[0] = clampByte(r / a)
			pixel[1] = clampByte(g / a)
			pixel[2] = clampByte(b / a)
			pixel[3] = clampByte(a * 255)
		}
	}
	return dst
}

// premultipliedSample returns the color of one source pixel with its RGB
// premultiplied by alpha (alpha normalized to [0, 1]).
func premultipliedSample(img *image.NRGBA, x, y int) (r, g, b, a float64) {
	pixel := img.NRGBAAt(img.Rect.Min.X+x, img.Rect.Min.Y+y)
	alpha := float64(pixel.A) / 255
	return float64(pixel.R) * alpha, float64(pixel.G) * alpha, float64(pixel.B) * alpha, alpha
}

func lerp(a, b, t float64) float64 { return a + (b-a)*t }

func clampByte(value float64) uint8 {
	value = math.Round(value)
	switch {
	case value <= 0:
		return 0
	case value >= 255:
		return 255
	default:
		return uint8(value)
	}
}
