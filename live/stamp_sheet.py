#!/usr/bin/env python3
"""Stamp (or check) the pet-live marker pixels on an engine14 sprite sheet.

The live renderer only takes over a pet canvas whose sheet carries three almost-transparent marker
pixels at its bottom-right: alpha 7, 4, 6 at (1533..1535, 1871). Any tool that re-encodes,
re-assembles or "cleans" the sheet (zeroing faint alpha) silently drops them, and the pet falls back to
the static baked frames. Run this after any such step, before installing.

  stamp_sheet.py SHEET.webp            stamp in place (lossless, exact) and verify
  stamp_sheet.py SHEET.webp --check    exit 0 if the markers are present, 1 if not
  stamp_sheet.py --heal                (repair) if the installed oni-particles sheet lost its markers but is a
                                       re-encode of an engine14 bake (workspace/avatar14/out*/: identical alpha,
                                       colours within lossy-codec noise), put that original lossless bake back
"""
import glob
import json
import os
import sys

# If Pillow is not importable, point this at the site-packages of the Python
# environment that has it (e.g. a venv), or just install Pillow.
# sys.path.insert(0, "/path/to/venv/lib/python3.14/site-packages")
import shutil  # noqa: E402

from PIL import Image, ImageChops, ImageStat  # noqa: E402

W, H, MARK = 1536, 1872, (7, 4, 6)


def has_markers(im):
    px = im.convert("RGBA")
    return all(abs(px.getpixel((W - 3 + i, H - 1))[3] - m) <= 1 for i, m in enumerate(MARK))


def _unmarked(im):
    px = im.convert("RGBA")
    for i in range(3):
        px.putpixel((W - 3 + i, H - 1), (0, 0, 0, 0))
    return px


def same_bake(a, b):
    """True when b is a re-encode of a: identical alpha (webp keeps alpha lossless even in lossy mode) and,
    premultiplied, a mean colour error per visible pixel under 8/255."""
    a, b = _unmarked(a), _unmarked(b)
    if a.getchannel("A").tobytes() != b.getchannel("A").tobytes():
        return False
    pa = Image.merge("RGB", a.convert("RGBa").split()[:3])
    pb = Image.merge("RGB", b.convert("RGBa").split()[:3])
    err = sum(ImageStat.Stat(ImageChops.difference(pa, pb)).sum) / 3
    visible = W * H - a.getchannel("A").histogram()[0]
    return visible > 0 and err / visible < 8


def stamp(path, im):
    im = im.convert("RGBA")
    for i, m in enumerate(MARK):
        im.putpixel((W - 3 + i, H - 1), (0, 0, 0, m))
    tmp = path + ".stamp.webp"
    im.save(tmp, "WEBP", lossless=True, exact=True, quality=100, method=6)
    if not has_markers(Image.open(tmp)):
        os.unlink(tmp)
        raise SystemExit("stamp did not survive the save")
    os.replace(tmp, path)


def heal():
    home = os.path.expanduser("~/.hermes")
    sheet = os.path.join(home, "pets/oni-particles/spritesheet.webp")
    state = os.path.join(home, "patches/pet-live/.heal_state.json")
    if not os.path.exists(sheet):
        return
    st = os.stat(sheet)
    sig = f"{st.st_mtime_ns}:{st.st_size}"
    try:
        if json.load(open(state)).get("sig") == sig:
            return                                    # this exact file was already looked at
    except Exception:
        pass
    im = Image.open(sheet)
    verdict = "ok"
    if im.size == (W, H) and not has_markers(im):
        bakes = sorted(glob.glob(os.path.join(home, "workspace/avatar14/out*/spritesheet.webp")),
                       key=os.path.getmtime, reverse=True)
        match = next((b for b in bakes if has_markers(Image.open(b)) and same_bake(Image.open(b), im)), None)
        if match:
            tmp = sheet + ".heal.webp"
            shutil.copyfile(match, tmp)
            os.replace(tmp, sheet)
            verdict = "restored original bake %s" % os.path.relpath(match, home)
            print("pet-live heal:", verdict)
            st = os.stat(sheet)
            sig = f"{st.st_mtime_ns}:{st.st_size}"
        else:
            verdict = "unmarked, not an engine14 bake - left alone"
    json.dump({"sig": sig, "verdict": verdict}, open(state, "w"))


def main():
    if "--heal" in sys.argv[1:]:
        heal()
        return
    if len(sys.argv) < 2:
        raise SystemExit(__doc__)
    path, check = sys.argv[1], "--check" in sys.argv[2:]
    im = Image.open(path)
    if im.size != (W, H):
        raise SystemExit(f"{path}: {im.size}, expected {W}x{H} (8x9 cells of 192x208)")
    ok = has_markers(im)
    if check:
        print("markers:", "present" if ok else "MISSING")
        sys.exit(0 if ok else 1)
    if ok:
        print("markers already present")
        return
    stamp(path, im)
    print("stamped", path)


if __name__ == "__main__":
    main()
