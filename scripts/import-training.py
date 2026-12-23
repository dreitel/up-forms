#!/usr/bin/env python3
"""Refresh portal-content/ from the training sources.

  python3 scripts/import-training.py ACADEMY_REPO SANDBOX_HTML DECKS_HTML
"""
import html, json, pathlib, re, sys

academy_repo, sandbox_src, decks_src = map(pathlib.Path, sys.argv[1:4])
out = pathlib.Path(__file__).resolve().parent.parent / 'portal-content'
out.mkdir(exist_ok=True)
SHIM = '<script src="../js/portal/shim.js"></script>'

def patch(s, old, new, count=1):
    if old not in s:
        sys.exit(f'Patch no longer matches, check the source: {old[:70]!r}')
    return s.replace(old, new, count)

# ---- Academy: the portal does sign-in and saving, so switch its own off ----
a = (academy_repo / 'index.html').read_text(encoding='utf-8')
a, n = re.subn(r'apiUrl: "[^"]*"', 'apiUrl: ""', a, count=1)
assert n == 1
a = patch(a, 'function sentLabel(r) {', 'function sentLabel(r) {\n    return "Saved to your portal record.";')
a = patch(a, '(r.sent ? (ONLINE ? "Saved" : "Sent") : (ONLINE || emailReady() ? "Waiting" : "Off"))', '"Saved"')
a = patch(a, "(ONLINE ? \"\" : '<h2>Start over</h2>", "(true ? \"\" : '<h2>Start over</h2>")
a = a.replace('saved in this browser', 'saved to your portal record').replace('in this browser and added', 'on your portal record and added')
a = patch(a, '<head>', '<head>\n' + SHIM + '\n<style>#switchBtn,#signOut,#forgetMe{display:none!important}</style>')
(out / 'academy.html').write_text(a, encoding='utf-8')

# ---- 1C sandbox ----
s = sandbox_src.read_text(encoding='utf-8')
s = s[s.index('<!DOCTYPE html><meta charset="utf-8">'):] if '<!DOCTYPE html><meta charset="utf-8">' in s else s
s = re.sub(r'\s*</body></html>\s*$', '', s)
s = patch(s, '<meta charset="utf-8">', '<meta charset="utf-8">' + SHIM)
(out / 'sandbox.html').write_text(s, encoding='utf-8')

# ---- Slide decks and Academy item names ----
d = decks_src.read_text(encoding='utf-8')
cats = {'i': 'Interior', 'e': 'Exterior', 'h': 'Handles & hardware', 'n': 'New products'}
decks = []
for url, cat, num, title, desc in re.findall(
        r'href="(https://docs\.google\.com/presentation/d/[^"]+)"[^>]*>\s*<span class="(?:num|n)(?: (\w))?">(\d+)</span>\s*<span><b>(.*?)</b><small>(.*?)</small>', d):
    decks.append({'id': f'd{int(num):02d}', 'n': int(num), 'cat': cats.get(cat, ''), 'title': html.unescape(title),
                  'desc': html.unescape(desc), 'url': url})
decks = sorted((x for x in decks if x['cat']), key=lambda x: x['n'])  # the side checklist repeats some decks
links = len(set(re.findall(r'https://docs\.google\.com/presentation/d/[\w-]+', d)))
if len(decks) != links:
    sys.exit(f'matched {len(decks)} of {links} decks')
src = ''.join(p.read_text(encoding='utf-8') for p in sorted((academy_repo / 'src').glob('*.js')))
items = [{'id': i, 'title': t} for i, t in re.findall(r'id: "(m\d+)", t: "([^"]+)"', src)]
items.sort(key=lambda x: int(x['id'][1:]))
items += [{'id': 'mid', 'title': 'Midpoint test'}, {'id': 'final', 'title': 'Final test'}]
(out / 'catalog.json').write_text(json.dumps({'decks': decks, 'academy': items}, indent=1, ensure_ascii=False), encoding='utf-8')
print(f'{len(decks)} decks, {len(items)} academy items')
