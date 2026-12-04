#!/usr/bin/env python3
"""Inject the live pet renderer (engine14.js + live14.js) into the Hermes desktop app.

The block goes into dist/index.html as an inline classic <script> right before </head>, so it runs
before the app's (deferred) module bundle and can hook CanvasRenderingContext2D.drawImage. The main
window and the pop-out overlay load the same index.html. Takes effect on the next app start or
window reload. Idempotent; re-signs the bundle (ad hoc) only when index.html changed.

  apply_live.py            inject / refresh
  apply_live.py --check    exit 0 if the current block is present, 1 if not
  apply_live.py --revert   remove the block
Runtime kill switch (no re-sign needed): localStorage.setItem('dyad.petLive','0') in the app.
"""
import hashlib
import os
import re
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
APP = os.path.expanduser("~/.hermes/hermes-agent/apps/desktop/release/mac-arm64/Hermes.app")
HTML = APP + "/Contents/Resources/app.asar.unpacked/dist/index.html"
RESIGN = os.path.expanduser("~/.hermes/cache/asar_swap/resign.sh")
BEGIN, END = "<!--dyad-pet-live:begin ", "<!--dyad-pet-live:end-->"
PAT = re.compile(re.escape(BEGIN) + r".*?" + re.escape(END), re.S)


def source():
    src = open(os.path.join(HERE, "engine14.js")).read() + "\n" + open(os.path.join(HERE, "live14.js")).read()
    for bad in ("</script", "<!--", "-->"):
        if bad in src:
            raise SystemExit("refusing: source contains %r" % bad)
    return src


def block(src):
    h = hashlib.sha1(src.encode()).hexdigest()[:12]
    return BEGIN + h + "-->" + "<script>" + src + "</script>" + END, h


def main():
    arg = sys.argv[1] if len(sys.argv) > 1 else ""
    if not os.path.exists(HTML):
        raise SystemExit("no index.html at " + HTML)
    html = open(HTML).read()
    cur = PAT.search(html)
    if arg == "--check":
        want = block(source())[1]
        ok = bool(cur) and (BEGIN + want) in cur.group(0)
        print("pet-live:", "current" if ok else ("stale" if cur else "missing"))
        sys.exit(0 if ok else 1)
    if arg == "--revert":
        new = PAT.sub("", html)
    else:
        blk, h = block(source())
        new = PAT.sub("", html)
        if "</head>" not in new:
            raise SystemExit("no </head> in index.html")
        new = new.replace("</head>", blk + "</head>", 1)
    if new == html:
        print("pet-live: unchanged")
        return
    open(HTML, "w").write(new)
    print("pet-live: %s (%d bytes)" % ("removed" if arg == "--revert" else "injected", len(new) - len(PAT.sub("", html))))
    r = subprocess.run([RESIGN, APP], capture_output=True, text=True)
    print((r.stdout.strip().splitlines() or [r.stderr.strip()[:200]])[-1])


if __name__ == "__main__":
    main()
