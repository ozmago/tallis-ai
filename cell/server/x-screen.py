#!/usr/bin/env python3
# cell-chromium (QW11): the cell's X screen, for what CDP cannot see or reach: Chromium's own prompts ("Save password?")
# drawn over the page. Two commands, on $DISPLAY:
#   grab X Y W H   writes the screen's pixels in that box to stdout, W*H*3 bytes of RGB, rows top to bottom
#   click X Y R G B   one left click at that screen point (XTEST, as a person's mouse), only when the 5 x 5 pixels around
#                     it still have that mean colour (read right before the click; exit 5 and no click otherwise)
# Only the standard library and the X libraries the image already has (python3 comes with supervisor, libXtst with
# x11vnc). Nothing is kept or logged; the caller decides when a click is allowed.
import ctypes
import ctypes.util
import sys


class XImage(ctypes.Structure):
    _fields_ = [
        ("width", ctypes.c_int), ("height", ctypes.c_int), ("xoffset", ctypes.c_int), ("format", ctypes.c_int),
        ("data", ctypes.POINTER(ctypes.c_ubyte)), ("byte_order", ctypes.c_int), ("bitmap_unit", ctypes.c_int),
        ("bitmap_bit_order", ctypes.c_int), ("bitmap_pad", ctypes.c_int), ("depth", ctypes.c_int),
        ("bytes_per_line", ctypes.c_int), ("bits_per_pixel", ctypes.c_int),
        ("red_mask", ctypes.c_ulong), ("green_mask", ctypes.c_ulong), ("blue_mask", ctypes.c_ulong),
    ]


def load(name, fallback):
    return ctypes.CDLL(ctypes.util.find_library(name) or fallback)


def main(argv):
    x11 = load("X11", "libX11.so.6")
    x11.XOpenDisplay.restype = ctypes.c_void_p
    x11.XOpenDisplay.argtypes = [ctypes.c_char_p]
    x11.XDefaultRootWindow.restype = ctypes.c_ulong
    x11.XDefaultRootWindow.argtypes = [ctypes.c_void_p]
    x11.XGetImage.restype = ctypes.POINTER(XImage)
    x11.XGetImage.argtypes = [ctypes.c_void_p, ctypes.c_ulong, ctypes.c_int, ctypes.c_int, ctypes.c_uint, ctypes.c_uint, ctypes.c_ulong, ctypes.c_int]
    x11.XFree.argtypes = [ctypes.c_void_p]
    x11.XFlush.argtypes = [ctypes.c_void_p]
    x11.XSync.argtypes = [ctypes.c_void_p, ctypes.c_int]
    x11.XCloseDisplay.argtypes = [ctypes.c_void_p]
    display = x11.XOpenDisplay(None)
    if not display:
        sys.stderr.write("no X display\n")
        return 2
    try:
        if len(argv) == 5 and argv[0] == "grab":
            x, y, w, h = (int(v) for v in argv[1:])
            if w < 1 or h < 1 or w > 4096 or h > 4096:
                return 64
            image = x11.XGetImage(display, x11.XDefaultRootWindow(display), x, y, w, h, 0xFFFFFFFF, 2)  # ZPixmap
            if not image:
                return 3
            img = image.contents
            if img.bits_per_pixel != 32:
                return 4
            raw = ctypes.string_at(img.data, img.bytes_per_line * h)
            out = bytearray(w * h * 3)
            for row in range(h):
                line = raw[row * img.bytes_per_line: row * img.bytes_per_line + w * 4]
                # BGRX, least significant byte first (the X server's own order on x86)
                out[row * w * 3: (row + 1) * w * 3: 3] = line[2::4]
                out[row * w * 3 + 1: (row + 1) * w * 3: 3] = line[1::4]
                out[row * w * 3 + 2: (row + 1) * w * 3: 3] = line[0::4]
            x11.XFree(img.data)
            x11.XFree(image)
            sys.stdout.buffer.write(bytes(out))
            return 0
        if len(argv) == 6 and argv[0] == "click":
            x, y = int(argv[1]), int(argv[2])
            expect = [int(v) for v in argv[3:6]]
            image = x11.XGetImage(display, x11.XDefaultRootWindow(display), x - 2, y - 2, 5, 5, 0xFFFFFFFF, 2)
            if not image or image.contents.bits_per_pixel != 32:
                return 3
            img = image.contents
            raw = ctypes.string_at(img.data, img.bytes_per_line * 5)
            sums = [0, 0, 0]
            for row in range(5):
                for col in range(5):
                    b, g, r = raw[row * img.bytes_per_line + col * 4: row * img.bytes_per_line + col * 4 + 3]
                    sums[0] += r; sums[1] += g; sums[2] += b
            x11.XFree(img.data)
            x11.XFree(image)
            if sum(abs(sums[i] / 25 - expect[i]) for i in range(3)) > 24:
                return 5
            xtst = load("Xtst", "libXtst.so.6")
            xtst.XTestFakeMotionEvent.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_ulong]
            xtst.XTestFakeButtonEvent.argtypes = [ctypes.c_void_p, ctypes.c_uint, ctypes.c_int, ctypes.c_ulong]
            xtst.XTestFakeMotionEvent(display, -1, x, y, 0)
            x11.XSync(display, 0)
            xtst.XTestFakeButtonEvent(display, 1, 1, 0)
            x11.XSync(display, 0)
            xtst.XTestFakeButtonEvent(display, 1, 0, 0)
            x11.XSync(display, 0)
            return 0
        sys.stderr.write("usage: x-screen.py grab X Y W H | click X Y R G B\n")
        return 64
    finally:
        x11.XCloseDisplay(display)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
