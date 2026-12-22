"""Draws the app icon: a trade ticket with a perforated stub and two candles.

Run: python3 tools/make_icons.py  (writes docs/icons/*.png). The artwork stays
inside the maskable safe zone, so one drawing serves every icon size.
"""

from pathlib import Path

from PIL import Image, ImageDraw

INK = (14, 23, 38, 255)
STAMP = (185, 168, 255, 255)
S = 1024


def draw() -> Image.Image:
    img = Image.new("RGBA", (S, S), INK)
    d = ImageDraw.Draw(img)
    x0, x1, y0, y1 = 0.18 * S, 0.82 * S, 0.30 * S, 0.70 * S
    d.rounded_rectangle([x0, y0, x1, y1], radius=0.06 * S, fill=STAMP)
    px, r = 0.64 * S, 0.045 * S
    for cy in (y0, y1):
        d.ellipse([px - r, cy - r, px + r, cy + r], fill=INK)
    dash, gap, w = 0.03 * S, 0.022 * S, 0.012 * S
    y = y0 + r + 0.01 * S
    while y + dash <= y1 - r - 0.01 * S:
        d.rectangle([px - w / 2, y, px + w / 2, y + dash], fill=INK)
        y += dash + gap
    stroke = int(0.02 * S)
    cx = 0.33 * S
    d.line([cx, 0.41 * S, cx, 0.60 * S], fill=INK, width=stroke)
    d.rectangle(
        [cx - 0.035 * S, 0.45 * S, cx + 0.035 * S, 0.55 * S],
        fill=STAMP,
        outline=INK,
        width=stroke,
    )
    cx = 0.48 * S
    d.line([cx, 0.35 * S, cx, 0.64 * S], fill=INK, width=stroke)
    d.rectangle([cx - 0.04 * S, 0.39 * S, cx + 0.04 * S, 0.58 * S], fill=INK)
    d.ellipse(
        [
            0.73 * S - 0.04 * S,
            0.5 * S - 0.04 * S,
            0.73 * S + 0.04 * S,
            0.5 * S + 0.04 * S,
        ],
        fill=INK,
    )
    return img


def main() -> None:
    out = Path(__file__).resolve().parent.parent / "docs" / "icons"
    out.mkdir(parents=True, exist_ok=True)
    art = draw()
    for name, size in [
        ("icon-512.png", 512),
        ("icon-192.png", 192),
        ("maskable-512.png", 512),
        ("apple-touch-icon.png", 180),
        ("favicon-32.png", 32),
    ]:
        art.resize((size, size), Image.LANCZOS).convert("RGB").save(out / name)
    print("icons written to", out)


if __name__ == "__main__":
    main()
