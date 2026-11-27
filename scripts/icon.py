# Renders build/icon.ico: a dark rounded tile with a "›_" prompt. Colour and coverage are scaled separately
# so the downsampled edges keep clean alpha instead of a dark fringe.
from pathlib import Path
from PIL import Image, ImageDraw

BG = (28, 30, 35)
FG = (143, 208, 189)
SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256]
SS = 8


def tile(size: int) -> Image.Image:
    n = size * SS
    mask = Image.new('L', (n, n), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, n - 1, n - 1], radius=n * 0.22, fill=255)

    color = Image.new('RGB', (n, n), BG)
    d = ImageDraw.Draw(color)
    w = max(n * 0.11, SS * 1.6)
    d.line([(n * 0.24, n * 0.30), (n * 0.46, n * 0.50), (n * 0.24, n * 0.70)], fill=FG, width=round(w), joint='curve')
    d.rectangle([n * 0.52, n * 0.70 - w / 2, n * 0.78, n * 0.70 + w / 2], fill=FG)

    out = color.resize((size, size), Image.LANCZOS).convert('RGBA')
    out.putalpha(mask.resize((size, size), Image.LANCZOS))
    return out


images = [tile(s) for s in SIZES]
dest = Path(__file__).resolve().parent.parent / 'build' / 'icon.ico'
images[-1].save(dest, format='ICO', sizes=[(s, s) for s in SIZES], append_images=images[:-1])
images[-1].save(dest.with_suffix('.png'))
print(dest)
