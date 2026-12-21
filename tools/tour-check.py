#!/usr/bin/env python3
"""Flag tour shots where the wanderer is missing from the frame.

The cloak is the only strong red in the game, so a shot with almost none of it
is a shot where the camera lost you (pulled into your back on a hill, a trunk
across the lens, fallen out of view). Daytime tours only: storm, night, the
Mire's grey and golden light mute the red, and flag shots where you are there.

    python3 tools/tour-check.py <tour-dir> [threshold]

Tour 70 (2026-12-21) flagged 7 of 104: 5 with you truly gone, the camera on
slopes (fixed in 289f25d / afb2e44), and 2 where you were there, dim (deep wood
shade, the Mire). Tour 71 after the fix: only those two in the Mire. Look at
what it flags before acting on it.
"""
import glob
import os
import sys

from PIL import Image


def red_pixels(path: str) -> int:
    im = Image.open(path).convert('RGB').resize((320, 200))
    px = im.load()
    n = 0
    for y in range(200):
        for x in range(320):
            r, g, b = px[x, y]
            if r > 90 and r > 2 * g and r > 2 * b:
                n += 1
    return n


def main() -> None:
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    folder = sys.argv[1]
    threshold = int(sys.argv[2]) if len(sys.argv) > 2 else 8
    shots = sorted(glob.glob(os.path.join(folder, 'tour-*.png')))
    if not shots:
        sys.exit(f'no tour-*.png in {folder}')
    missing = [(n, p) for p in shots if (n := red_pixels(p)) < threshold]
    print(f'{len(shots)} shots; {len(missing)} with the cloak (almost) gone (under {threshold} red pixels at 320x200):')
    for n, p in missing:
        print(f'  {n:4d}  {os.path.basename(p)}')


if __name__ == '__main__':
    main()
