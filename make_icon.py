"""Draws the app icon (1024px PNG) — a library-green rounded square with a white envelope."""

import sys

from PIL import Image, ImageDraw, ImageFilter

S = 1024
out = sys.argv[1]

img = Image.new("RGBA", (S, S), (0, 0, 0, 0))

# macOS icon grid: 824px rounded square centered, with a soft shadow.
shadow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
ImageDraw.Draw(shadow).rounded_rectangle((100, 112, 924, 936), 185, fill=(0, 0, 0, 90))
img.alpha_composite(shadow.filter(ImageFilter.GaussianBlur(18)))

# Vertical gradient body.
grad = Image.new("RGBA", (S, S))
top, bottom = (38, 112, 84), (22, 76, 56)
for y in range(S):
    t = y / S
    ImageDraw.Draw(grad).line([(0, y), (S, y)], fill=tuple(int(a + (b - a) * t) for a, b in zip(top, bottom)) + (255,))
mask = Image.new("L", (S, S), 0)
ImageDraw.Draw(mask).rounded_rectangle((100, 100, 924, 924), 185, fill=255)
img.paste(grad, (0, 0), mask)

d = ImageDraw.Draw(img)
# Envelope.
x0, y0, x1, y1 = 262, 352, 762, 692
d.rounded_rectangle((x0, y0, x1, y1), 44, fill=(255, 255, 255, 255))
d.line([(x0 + 30, y0 + 40), ((x0 + x1) // 2, y0 + 205), (x1 - 30, y0 + 40)], fill=(29, 90, 67, 255), width=34, joint="curve")
img.save(out)
