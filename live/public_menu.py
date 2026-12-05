#!/usr/bin/env python3
"""Build live/shrine_menu.js, the public cut of the pet's right-click shrine menu.

The desktop pet's own menu script (dyad-pet-fx.js in the source repo) is wired to one machine: its
reactions call a local speech server and fall back to sending a prompt into the Hermes chat, and its
gate menu screenshots the window behind the torii for the agent. None of that may reach other people.
This keeps the parts that are only the pet (the explode effect, the shrine menu, the right-click
hook) and drops the rest:

  - reactions announce a DOM event, 'oni-pet:react' with detail {action}, and send nothing anywhere;
  - the gate menu is left out (right-clicking the gate gives the app's normal menu);
  - the bootstrap that opens the shrine menu on a right-click over the pet is appended.

  python3 live/public_menu.py PATH/TO/dyad-pet-fx.js      writes live/shrine_menu.js next to this file

It refuses to write anything that still talks to a server or the agent (see apply_live.FORBIDDEN).
"""
import os
import re
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from apply_live import forbidden_in  # noqa: E402

OUT = os.path.join(HERE, "shrine_menu.js")

HEADER = ("/* Oni pet: the shrine menu and the explode effect, public build (made by live/public_menu.py).\n"
          "   Reactions stay on this machine: each one fires a DOM event, 'oni-pet:react' with detail {action},\n"
          "   for anyone who wants to hook it. Nothing is sent anywhere. */\n")

REACT = ("/* Public build: a reaction is a DOM event and nothing else; no server, no agent. */\n"
         "function shrineReact(a){try{window.dispatchEvent(new CustomEvent('oni-pet:react',{detail:{action:a}}));}catch(e){}}\n")

BOOT = r"""
/* Right-click over the pet opens the shrine menu. Capture phase, so the app's own menu stays shut there;
   anywhere else the right-click is left alone. */
(function(){try{
  if(window.__dyadBoot)return;
  try{window.__dyadOv=(location.search+'').indexOf('overlay')>-1||!!window.__dyadIsOverlay;}catch(e){}
  window.__dyadBoot='oni-pet';
  function pickPet(e){
    var g=document.querySelectorAll('[style*="cursor: grab"]'),best=null,ba=1e12;
    for(var i=0;i<g.length;i++){var b=g[i].getBoundingClientRect();
      if(b.width>60&&b.height>60&&e.clientX>=b.x&&e.clientX<=b.right&&e.clientY>=b.y&&e.clientY<=b.bottom)
        {var a=b.width*b.height;if(a<ba){ba=a;best=g[i];}}}
    if(best)return best;
    return (e.target.closest?e.target.closest('[style*="cursor: grab"]'):null);
  }
  window.addEventListener('contextmenu',function(e){
    if(typeof window.__dyadShrineMenu!=='function')return;
    try{
      if(e.target&&e.target.closest&&e.target.closest('input,textarea,[contenteditable]'))return;
      var pet=pickPet(e);if(!pet)return;
      e.preventDefault();e.stopImmediatePropagation();
      window.__dyadShrineMenu(e,pet,window.__dyadOv);
    }catch(err){console.warn('oni-pet menu',err);}
  },true);
}catch(e){console.warn('oni-pet boot',e);}})();
"""


def sub1(pattern, repl, text, flags=0):
    new, n = re.subn(pattern, lambda m: repl, text, count=1, flags=flags)
    if n != 1:
        raise SystemExit("public_menu: the source changed shape, no match for %r; update this script" % pattern[:60])
    return new


def build(src):
    gate = src.find("THE GATE MENU")
    if gate < 0:
        raise SystemExit("public_menu: no gate menu section found; update this script")
    body = src[:src.rfind("/*", 0, gate)].rstrip() + "\n"
    body = sub1(r"\A/\*[^\n]*\*/\n", HEADER, body)
    body = sub1(r"/\* Reflex arc.*?\nvar EXPLODE_PROMPT='[^\n]*';\n", REACT, body, re.S)
    body = sub1(r"shrineReact\('explode',api,EXPLODE_PROMPT\);", "shrineReact('explode');", body)
    body = sub1(r"shrineReact\(it\[0\],api,'[^\n]*?'\);", "shrineReact(it[0]);", body)
    return body + BOOT


def main():
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    out = build(open(sys.argv[1], encoding="utf-8").read())
    bad = forbidden_in(out)
    if bad:
        raise SystemExit("public_menu: refusing, the result still contains %s" % ", ".join(bad))
    tmp = OUT[:-3] + ".tmp.js"
    open(tmp, "w", encoding="utf-8").write(out)
    try:
        chk = subprocess.run(["node", "--check", tmp], capture_output=True, text=True)
    except FileNotFoundError:
        chk = None
        print("note: node not found, so the result was not syntax-checked")
    if chk is not None and chk.returncode != 0:
        os.remove(tmp)
        raise SystemExit("public_menu: the result does not parse: " + chk.stderr[:300])
    os.replace(tmp, OUT)
    print("wrote %s (%d bytes)" % (OUT, len(out)))


if __name__ == "__main__":
    main()
