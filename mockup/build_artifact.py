"""Make the shareable artifact page from index.html.

The artifact frame blocks map iframes, keeps its own <html>/<head> skeleton and sets the
viewer's theme on <html data-theme>, so this swaps those parts and leaves the rest alone.
Usage: python build_artifact.py <output.html>
"""
import re
import sys
from pathlib import Path

src = Path(__file__).with_name("index.html").read_text(encoding="utf-8")
out = src


def swap(old, new, count=1):
    global out
    if out.count(old) < 1:
        raise SystemExit(f"not found: {old[:60]!r}")
    out = out.replace(old, new, count)


# skeleton: the artifact host adds doctype, html, head, body
out = re.sub(r"<!doctype html>\s*<html[^>]*>\s*<head>\s*", "", out)
out = re.sub(r'<meta charset="utf-8">\s*<meta name="viewport"[^>]*>\s*', "", out)
swap("<title>Lepak: where should we meet?</title>", "<title>Lepak</title>")
swap("</head>\n<body>\n", "")
swap("</body>\n</html>", "")

# theme: dark by default, light from the device or the viewer's toggle
swap(
    '(function(){var t=localStorage.getItem("lepak-theme")||(matchMedia("(prefers-color-scheme: light)").matches?"light":"dark");document.documentElement.dataset.theme=t;})();',
    'try{var t=localStorage.getItem("lepak-theme");if(t)document.documentElement.dataset.theme=t;}catch(e){}',
)
m = re.search(r"\[data-theme=dark\]\{(.*?)\}\n\[data-theme=light\]\{(.*?)\}\n", out, re.S)
dark, light = m.group(1), m.group(2)
out = out.replace(
    m.group(0),
    ":root{" + dark + ";color-scheme:dark}\n"
    "@media (prefers-color-scheme: light){:root:not([data-theme=dark]){" + light + ";color-scheme:light}}\n"
    ":root[data-theme=light]{" + light + ";color-scheme:light}\n",
)
swap(
    'theme=()=>document.documentElement.dataset.theme;',
    'theme=()=>document.documentElement.dataset.theme||(matchMedia("(prefers-color-scheme: light)").matches?"light":"dark");',
)
swap('localStorage.setItem("lepak-theme",t);', 'try{localStorage.setItem("lepak-theme",t);}catch(e){}')

# no iframes allowed: show a close-up of our own map instead
swap(
    '<div class="gmap"><iframe id="gframe" title="Google Map of the meeting spot" loading="lazy" referrerpolicy="no-referrer-when-downgrade"></iframe></div>',
    '<div class="gmap"><canvas id="mini" aria-label="Close-up of the meeting spot"></canvas></div>',
)
swap(".gmap iframe{width:100%;height:100%;border:0;display:block}", ".gmap canvas{width:100%;height:100%;display:block}")
swap("[data-theme=dark] .gmap iframe{filter:invert(.9) hue-rotate(180deg) saturate(.6) brightness(.9)}\n", "")
swap(
    '$("gframe").src=`https://maps.google.com/maps?q=${q}&z=15&output=embed`;',
    "",
)  # index.html already calls drawMini(), which draws into #mini when it exists
swap(
    "Mockup: roads here are generated. The real app uses OpenStreetMap roads and suggests a real café or food court nearby.",
    "Mockup: roads here are generated. The real app uses OpenStreetMap roads, shows a Google map of the spot here and suggests a real café or food court nearby.",
)

# the page link inside the frame is not the share link, so drop our Share button
out = re.sub(r'\s*<button class="ghost" id="share".*?</button>', "", out, count=1, flags=re.S)
swap(
    '$("share").addEventListener("click",async()=>{try{await navigator.clipboard.writeText(location.href);toast("Link copied");}catch{toast("Your browser blocked copying");}});\n',
    "",
)

# follow the viewer's theme when it changes
swap(
    "paintThemeBtn();layout();drawBase();",
    """new MutationObserver(()=>{paintThemeBtn();redrawAll();renderFriends();}).observe(document.documentElement,{attributes:true,attributeFilter:["data-theme"]});
matchMedia("(prefers-color-scheme: light)").addEventListener("change",()=>{paintThemeBtn();redrawAll();renderFriends();});
paintThemeBtn();layout();drawBase();""",
)
# the toggle already redraws through the observer
swap('paintThemeBtn();redrawAll();renderFriends();});\n\n// ---------- the run', '});\n\n// ---------- the run')

for bad in ("<iframe", "<!doctype", "<body", "gframe", '"share"'):
    assert bad not in out, bad
Path(sys.argv[1]).write_text(out, encoding="utf-8")
print("wrote", sys.argv[1], len(out), "chars")
