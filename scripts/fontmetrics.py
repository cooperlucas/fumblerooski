# Character widths of the preview-image fonts (worker/fonts), so the worker can size a team name to fit before drawing.
# Run: python3 scripts/fontmetrics.py   -> writes worker/fontmetrics.js
from fontTools.ttLib import TTFont
import json, os
here = os.path.dirname(os.path.abspath(__file__))
out = {}
for name in ('RooskiDisplay', 'RooskiBold', 'RooskiText'):
    f = TTFont(os.path.join(here, '..', 'worker', 'fonts', name + '.ttf'))
    upm = f['head'].unitsPerEm; cmap = f.getBestCmap(); hmtx = f['hmtx']
    w = {}
    for cp, g in cmap.items():
        w[chr(cp)] = round(hmtx[g][0] * 1000 / upm)
    out[name] = w
with open(os.path.join(here, '..', 'worker', 'fontmetrics.js'), 'w') as fh:
    fh.write('// Made by scripts/fontmetrics.py: advance width of each character per 1000 units of font size.\n')
    fh.write('export const WIDTHS = ' + json.dumps(out, ensure_ascii=False, separators=(',', ':')) + ';\n')
print('ok')
