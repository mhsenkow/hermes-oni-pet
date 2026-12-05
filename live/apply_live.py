#!/usr/bin/env python3
"""Install the live oni (real-time SPH renderer, pantheon and shrine menu) into the Hermes desktop app.

The pet must be installed and selected first (skills/oni-particles/scripts/install_pet.py): the
renderer only switches on for that pet's sheet, and any other pet is left as the app draws it.

  python3 live/apply_live.py              find the app, install or refresh, then restart Hermes
  python3 live/apply_live.py --check      exit 0 if this version is installed, 1 if not
  python3 live/apply_live.py --revert     take it out again
  python3 live/apply_live.py --app PATH   use this app (a Hermes*.app, or a Windows/Linux resources folder)
  python3 live/apply_live.py --list       show the apps it can find

What it does: puts shrine_menu.js, engine14.js and live14.js into the app's dist/index.html as two
inline <script>s in one marked block before </head> (the main window and the pop-out overlay both
load that file), keeps a copy of the original index.html the first time, and on macOS re-signs the
app ad hoc so it still verifies. Nothing is downloaded and nothing is sent anywhere; it refuses to
install a script that would contact a server or the agent.

Where it works:
  - an app built from source with `hermes desktop` (macOS, Windows, Linux): found automatically;
  - the prebuilt macOS app in /Applications: only with --resign-signed, because changing it replaces
    the Hermes developer signature with a local one (macOS may ask again for permissions, and an app
    update puts the original back; re-run this after updating). Your terminal may also need App
    Management permission (System Settings > Privacy & Security) to change it;
  - not the prebuilt Windows (MSIX) or Linux (AppImage) apps: those are read-only. Build the app
    with `hermes desktop` and run this again.
Runtime switch without re-patching: in the app, localStorage.setItem('dyad.petLive','0') and reload.
"""
import argparse
import glob
import hashlib
import os
import re
import shutil
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
HOME = os.path.expanduser(os.environ.get("HERMES_HOME") or "~/.hermes")
SOURCES = ("shrine_menu.js", "engine14.js", "live14.js")
BEGIN, END = "<!--dyad-pet-live:begin ", "<!--dyad-pet-live:end-->"   # same marks as earlier versions
PAT = re.compile(re.escape(BEGIN) + r".*?" + re.escape(END), re.S)
ORIG = ".oni-pet.orig"

# Anything that would reach a server or the Hermes agent from the pet. The public pet does neither.
FORBIDDEN = ["127.0.0.1", "localhost", "fetch(", "XMLHttpRequest", "sendBeacon", "WebSocket", "EventSource",
             "new Image(", "api.control", ".control(", "type:'submit'", 'type:"submit"', "dyad-say",
             "remember_fact", "Obsidian", "gateLook"]


def forbidden_in(text):
    return [f for f in FORBIDDEN if f in text]


def source():
    parts = []
    for name in SOURCES:
        path = os.path.join(HERE, name)
        if not os.path.isfile(path):
            raise SystemExit("missing %s next to this script" % name)
        src = open(path, encoding="utf-8").read()
        bad = forbidden_in(src)
        if bad:
            raise SystemExit("refusing: %s contains %s (the public pet never contacts a server or the agent)"
                             % (name, ", ".join(bad)))
        for tag in ("</script", "<!--", "-->"):
            if tag in src:
                raise SystemExit("refusing: %s contains %r, which would break the inline script" % (name, tag))
        parts.append(src)
    return parts


def block(parts):
    menu, engine, live = parts
    h = hashlib.sha1("\n".join(parts).encode()).hexdigest()[:12]
    return BEGIN + h + "-->" + "<script>" + menu + "</script><script>" + engine + "\n" + live + "</script>" + END, h


# ---- finding the app -------------------------------------------------------------------------------

def resources_of(app):
    """The app's resources folder, from a Hermes*.app or a resources folder (or its parent)."""
    app = os.path.abspath(os.path.expanduser(app))
    for cand in (os.path.join(app, "Contents", "Resources"), app, os.path.join(app, "resources")):
        if os.path.isfile(os.path.join(cand, "app.asar.unpacked", "dist", "index.html")):
            return cand
    return None


def candidates():
    rel = os.path.join(HOME, "hermes-agent", "apps", "desktop", "release")
    found = []
    for pat in ("mac*/Hermes*.app", "win*-unpacked", "linux*-unpacked"):
        found += sorted(glob.glob(os.path.join(rel, pat)), key=os.path.getmtime, reverse=True)
    if sys.platform == "darwin":
        for d in ("/Applications", os.path.expanduser("~/Applications")):
            found += sorted(glob.glob(os.path.join(d, "Hermes*.app")))
    return [a for a in found if resources_of(a)]


def mac_bundle(res):
    """The .app a resources folder belongs to, on macOS; None elsewhere."""
    if res.endswith(os.path.join("Contents", "Resources")):
        return os.path.dirname(os.path.dirname(res))
    return None


# ---- macOS signature ---------------------------------------------------------------------------------

def signature(app):
    r = subprocess.run(["codesign", "-dv", "--verbose=2", app], capture_output=True, text=True)
    out = r.stdout + r.stderr
    if "Signature=adhoc" in out:
        return "adhoc"
    if "Authority=" in out:
        return "developer"
    return "unsigned"


def sign(path, tmpdir):
    ent = subprocess.run(["codesign", "-d", "--entitlements", ":-", path], capture_output=True)
    args = ["codesign", "-s", "-", "--force", "-o", "runtime"]
    if ent.returncode == 0 and ent.stdout.strip():
        plist = os.path.join(tmpdir, "ent.plist")
        open(plist, "wb").write(ent.stdout)
        args += ["--entitlements", plist]
    return subprocess.run(args + [path], capture_output=True, text=True).returncode == 0


def resign(app):
    """Ad hoc, innermost first: frameworks and libraries, helper apps, then the app."""
    with tempfile.TemporaryDirectory() as tmp:
        fw = os.path.join(app, "Contents", "Frameworks")
        inner = []
        for root, dirs, files in os.walk(fw):
            for d in dirs:
                if d.endswith(".framework"):
                    inner.append(os.path.join(root, d))
            for f in files:
                if f.endswith(".dylib"):
                    inner.append(os.path.join(root, f))
        inner.sort(key=lambda p: -p.count(os.sep))
        for p in inner:
            sign(p, tmp)
        helpers = [os.path.join(r, d) for r, ds, _ in os.walk(os.path.join(app, "Contents")) for d in ds if d.endswith(".app")]
        for h in sorted(helpers, key=lambda p: -p.count(os.sep)):
            sign(h, tmp)
        if not sign(app, tmp):
            return False
    return subprocess.run(["codesign", "--verify", app], capture_output=True).returncode == 0


# ---- the pet sheet -----------------------------------------------------------------------------------

def check_pet():
    ours = os.path.join(HERE, "..", "skills", "oni-particles", "assets", "pet", "spritesheet.webp")
    theirs = os.path.join(HOME, "pets", "oni-particles", "spritesheet.webp")
    if not os.path.isfile(theirs):
        print("note: the oni-particles pet is not installed yet. Run skills/oni-particles/scripts/install_pet.py,\n"
              "      or the live renderer has nothing to switch on for.")
    elif os.path.isfile(ours) and open(ours, "rb").read() != open(theirs, "rb").read():
        print("note: the installed oni-particles sheet is not this repo's. Run install_pet.py again; the live\n"
              "      renderer only switches on for a sheet with its marker pixels (see stamp_sheet.py).")


# ---- main --------------------------------------------------------------------------------------------

def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--app", help="a Hermes*.app, or a Windows/Linux resources folder")
    ap.add_argument("--check", action="store_true")
    ap.add_argument("--revert", action="store_true")
    ap.add_argument("--list", action="store_true")
    ap.add_argument("--resign-signed", action="store_true",
                    help="allow changing a developer-signed app (it gets a local signature instead)")
    args = ap.parse_args()

    if args.list:
        apps = candidates()
        print("\n".join(apps) if apps else "no Hermes desktop app found")
        return
    if args.app:
        res = resources_of(args.app)
        if not res:
            raise SystemExit("no app.asar.unpacked/dist/index.html under %s" % args.app)
    else:
        apps = candidates()
        if not apps:
            raise SystemExit("no Hermes desktop app found. Build it with `hermes desktop`, or pass --app PATH.\n"
                             "(The prebuilt Windows and Linux apps are read-only and can't take the live pet.)")
        res = resources_of(apps[0])
        if len(apps) > 1:
            print("using %s (others: %s; pick one with --app)" % (apps[0], ", ".join(apps[1:])))
    html_path = os.path.join(res, "app.asar.unpacked", "dist", "index.html")
    html = open(html_path, encoding="utf-8").read()
    cur = PAT.search(html)

    if args.check:
        want = block(source())[1]
        ok = bool(cur) and (BEGIN + want) in cur.group(0)
        print("pet-live:", "current" if ok else ("older version" if cur else "not installed"), "in", html_path)
        sys.exit(0 if ok else 1)

    if args.revert:
        new = PAT.sub("", html)
    else:
        blk, _ = block(source())
        new = PAT.sub("", html)
        if "</head>" not in new:
            raise SystemExit("no </head> in %s" % html_path)
        new = new.replace("</head>", blk + "</head>", 1)
    if new == html:
        print("pet-live: already %s in %s" % ("out" if args.revert else "current", html_path))
        if not args.revert:
            check_pet()
        return

    app = mac_bundle(res) if sys.platform == "darwin" else None
    sig = signature(app) if app else None
    if sig == "developer" and not args.resign_signed:
        raise SystemExit(
            "%s carries the Hermes developer signature. Changing it replaces that with a local (ad hoc)\n"
            "signature: macOS may ask again for permissions the app had, and an app update puts the original\n"
            "back (run this again afterwards). To go ahead, add --resign-signed. Or build the app from source\n"
            "with `hermes desktop` and install into that one instead." % app)

    backup = html_path + ORIG
    try:
        if not os.path.exists(backup):
            shutil.copy2(html_path, backup)
        tmp = html_path + ".oni-pet.tmp"
        open(tmp, "w", encoding="utf-8").write(new)
        os.replace(tmp, html_path)
    except PermissionError:
        raise SystemExit("can't write %s.\nOn macOS, give your terminal App Management permission (System Settings >\n"
                         "Privacy & Security), or use an app built with `hermes desktop`." % html_path)
    print("pet-live: %s in %s" % ("removed" if args.revert else "installed", html_path))

    if app and sig in ("adhoc", "developer"):
        print("re-signing %s (ad hoc) ..." % app)
        print("signature OK" if resign(app) else
              "re-signing failed: run `codesign --verify %s` to see why; --revert undoes the change" % app)
    if not args.revert:
        check_pet()
    print("Restart Hermes (or reload its window) to %s." % ("drop the live pet" if args.revert else "see him live"))


if __name__ == "__main__":
    main()
