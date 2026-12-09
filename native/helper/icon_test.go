package main

import (
	"bytes"
	"image"
	"image/color"
	"image/png"
	"testing"

	"topmost/helper/internal/protocol"
)

func solidNRGBA(width, height int, value color.NRGBA) *image.NRGBA {
	img := image.NewNRGBA(image.Rect(0, 0, width, height))
	for y := 0; y < height; y++ {
		for x := 0; x < width; x++ {
			img.SetNRGBA(x, y, value)
		}
	}
	return img
}

func decodeIconPNG(t *testing.T, data []byte) image.Image {
	t.Helper()
	if len(data) == 0 {
		t.Fatal("empty PNG data")
	}
	img, err := png.Decode(bytes.NewReader(data))
	if err != nil {
		t.Fatalf("png.Decode() error = %v", err)
	}
	return img
}

// iconPixel returns the pixel as non-premultiplied 8-bit NRGBA. It is only used
// with fully opaque or fully transparent pixels in these tests.
func iconPixel(t *testing.T, img image.Image, x, y int) color.NRGBA {
	t.Helper()
	r, g, b, a := img.At(x, y).RGBA()
	return color.NRGBA{R: uint8(r >> 8), G: uint8(g >> 8), B: uint8(b >> 8), A: uint8(a >> 8)}
}

func assertPixel(t *testing.T, img image.Image, x, y int, want color.NRGBA) {
	t.Helper()
	if got := iconPixel(t, img, x, y); got != want {
		t.Fatalf("pixel (%d,%d) = %+v, want %+v", x, y, got, want)
	}
}

func TestComposeIconPNGTinySourceFillsCanvas(t *testing.T) {
	red := color.NRGBA{R: 255, A: 255}
	data, err := composeIconPNG(solidNRGBA(1, 1, red), 0) // 0 -> default 64
	if err != nil {
		t.Fatalf("composeIconPNG() error = %v", err)
	}
	img := decodeIconPNG(t, data)
	if bounds := img.Bounds(); bounds.Dx() != protocol.DefaultIconSize || bounds.Dy() != protocol.DefaultIconSize {
		t.Fatalf("icon bounds = %v, want %dx%d", bounds, protocol.DefaultIconSize, protocol.DefaultIconSize)
	}
	assertPixel(t, img, 0, 0, red)
	assertPixel(t, img, 32, 32, red)
	assertPixel(t, img, 63, 63, red)
}

func TestComposeIconPNGLetterboxesWideIcon(t *testing.T) {
	red := color.NRGBA{R: 255, A: 255}
	transparent := color.NRGBA{}
	data, err := composeIconPNG(solidNRGBA(100, 50, red), 64)
	if err != nil {
		t.Fatalf("composeIconPNG() error = %v", err)
	}
	img := decodeIconPNG(t, data)
	if bounds := img.Bounds(); bounds.Dx() != 64 || bounds.Dy() != 64 {
		t.Fatalf("icon bounds = %v, want 64x64", bounds)
	}
	// 100x50 contains into 64x64 -> 64x32 centered vertically at y=16.
	assertPixel(t, img, 0, 0, transparent)
	assertPixel(t, img, 63, 0, transparent)
	assertPixel(t, img, 0, 15, transparent)
	assertPixel(t, img, 32, 16, red)
	assertPixel(t, img, 32, 32, red)
	assertPixel(t, img, 32, 47, red)
	assertPixel(t, img, 32, 48, transparent)
	assertPixel(t, img, 63, 63, transparent)
}

func TestComposeIconPNGLetterboxesTallIcon(t *testing.T) {
	red := color.NRGBA{R: 255, A: 255}
	transparent := color.NRGBA{}
	data, err := composeIconPNG(solidNRGBA(50, 100, red), 64)
	if err != nil {
		t.Fatalf("composeIconPNG() error = %v", err)
	}
	img := decodeIconPNG(t, data)
	// 50x100 contains into 64x64 -> 32x64 centered horizontally at x=16.
	assertPixel(t, img, 0, 32, transparent)
	assertPixel(t, img, 15, 32, transparent)
	assertPixel(t, img, 16, 32, red)
	assertPixel(t, img, 47, 32, red)
	assertPixel(t, img, 48, 32, transparent)
}

func TestComposeIconPNGClampsSize(t *testing.T) {
	src := solidNRGBA(10, 10, color.NRGBA{G: 255, A: 255})
	cases := map[int]int{
		0:    protocol.DefaultIconSize,
		8:    protocol.MinIconSize,
		64:   64,
		96:   96,
		1000: protocol.MaxIconSize,
		-5:   protocol.MinIconSize,
	}
	for input, want := range cases {
		data, err := composeIconPNG(src, input)
		if err != nil {
			t.Fatalf("composeIconPNG(size=%d) error = %v", input, err)
		}
		img := decodeIconPNG(t, data)
		if bounds := img.Bounds(); bounds.Dx() != want || bounds.Dy() != want {
			t.Fatalf("size %d -> bounds %v, want %dx%d", input, bounds, want, want)
		}
	}
}

func TestComposeIconPNGHonorsSubImage(t *testing.T) {
	// 20x20 canvas with a blue 10x10 square in the middle; crop a 12x12
	// sub-image so one transparent pixel border remains around the blue square.
	full := image.NewNRGBA(image.Rect(0, 0, 20, 20))
	blue := color.NRGBA{B: 255, A: 255}
	for y := 5; y < 15; y++ {
		for x := 5; x < 15; x++ {
			full.SetNRGBA(x, y, blue)
		}
	}
	sub, ok := full.SubImage(image.Rect(4, 4, 16, 16)).(*image.NRGBA)
	if !ok {
		t.Fatal("SubImage did not return *image.NRGBA")
	}
	data, err := composeIconPNG(sub, 32)
	if err != nil {
		t.Fatalf("composeIconPNG() error = %v", err)
	}
	img := decodeIconPNG(t, data)
	// 12x12 sub-image with a 1px transparent border and a 10x10 blue center
	// scaled to 32x32: corner transparent, center blue.
	assertPixel(t, img, 0, 0, color.NRGBA{})
	assertPixel(t, img, 16, 16, blue)
	assertPixel(t, img, 31, 31, color.NRGBA{})
}

func TestComposeIconPNGPreservesAlpha(t *testing.T) {
	// 2x2 source: left column opaque red, right column fully transparent.
	src := image.NewNRGBA(image.Rect(0, 0, 2, 2))
	src.SetNRGBA(0, 0, color.NRGBA{R: 255, A: 255})
	src.SetNRGBA(0, 1, color.NRGBA{R: 255, A: 255})
	data, err := composeIconPNG(src, 16)
	if err != nil {
		t.Fatalf("composeIconPNG() error = %v", err)
	}
	img := decodeIconPNG(t, data)
	if bounds := img.Bounds(); bounds.Dx() != 16 || bounds.Dy() != 16 {
		t.Fatalf("icon bounds = %v, want 16x16", bounds)
	}
	// Bilinear interpolation blends across the column boundary in the middle,
	// but the outermost pixels keep the source colors.
	assertPixel(t, img, 0, 0, color.NRGBA{R: 255, A: 255})
	assertPixel(t, img, 0, 15, color.NRGBA{R: 255, A: 255})
	if got := iconPixel(t, img, 15, 0); got.A != 0 {
		t.Fatalf("right edge alpha = %d, want 0", got.A)
	}
	if got := iconPixel(t, img, 15, 15); got.A != 0 {
		t.Fatalf("bottom right alpha = %d, want 0", got.A)
	}
}

func TestComposeIconPNGEmptySource(t *testing.T) {
	if _, err := composeIconPNG(image.NewNRGBA(image.Rect(0, 0, 0, 0)), 64); err == nil {
		t.Fatal("composeIconPNG(empty) = nil error, want error")
	}
	if _, err := composeIconPNG(nil, 64); err == nil {
		t.Fatal("composeIconPNG(nil) = nil error, want error")
	}
}
