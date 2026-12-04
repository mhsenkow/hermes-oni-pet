#!/usr/bin/env python3
"""Install the Oni Particles pet into a Hermes home and (optionally) select it.

Usage:
    python3 install_pet.py [--no-select] [--home /path/to/.hermes]

Copies assets/pet/ into $HERMES_HOME/pets/oni-particles/, clears the thumb
cache, and selects the pet via `hermes config set display.pet.slug oni-particles`.
"""
import argparse
import os
import shutil
import subprocess
import sys
from pathlib import Path

SLUG = "oni-particles"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--home", default=os.environ.get("HERMES_HOME", "~/.hermes"),
                    help="Hermes home (default: $HERMES_HOME or ~/.hermes)")
    ap.add_argument("--no-select", action="store_true",
                    help="Install without making the pet active")
    args = ap.parse_args()

    here = Path(__file__).resolve().parent.parent / "assets" / "pet"
    src_pet, src_sheet = here / "pet.json", here / "spritesheet.webp"
    for f in (src_pet, src_sheet):
        if not f.exists():
            print(f"missing {f}", file=sys.stderr)
            return 1

    dest = Path(args.home).expanduser() / "pets" / SLUG
    dest.mkdir(parents=True, exist_ok=True)
    shutil.copy2(src_sheet, dest / "spritesheet.webp")
    if not (dest / "pet.json").exists():
        shutil.copy2(src_pet, dest / "pet.json")

    # A running overlay can hold the old frame set; drop the thumbnail cache.
    thumb = dest.parent / ".thumbs" / f"{SLUG}.png"
    thumb.unlink(missing_ok=True)

    if not args.no_select:
        r = subprocess.run(["hermes", "config", "set", "display.pet.slug", SLUG])
        if r.returncode != 0:
            print("installed, but could not auto-select (run: "
                  f"hermes config set display.pet.slug {SLUG})")
            return 0
    print(f"installed to {dest}" + ("" if args.no_select else " and selected"))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
