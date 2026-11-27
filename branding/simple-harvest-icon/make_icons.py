#!/usr/bin/env python3
"""Builds the Simple Harvest app icon (SVG master, PNG, ICO, ICNS).

Inputs (same folder):
  ribbon.json      vector paths of the logo's lower ribbon, taken from the PDF
  cows.png         the logo's cow photo cut-out, rendered from the PDF
Outputs go to --out (default: ./out).
"""
import argparse, base64, io, json, math, os, struct, sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
CHAR = "#231F20"        # logo charcoal  (0.137 0.122 0.125 CMYK-K)
YEL = "#EFD954"         # logo ribbon yellow
YEL_D = "#B09E45"       # logo ribbon fold (tail) yellow
BLUE_TOP, BLUE_BOT = "#0E436E", "#55789A"   # logo sky gradient colours

K = 1.4                # vertical stretch of the ribbon (chunkier for small sizes)
RIB_TOP = 558.0         # ribbon top edge in logo coordinates (stretch pivot)

COWS_BOX = (133.5, 111.0, 1158.5, 811.5)  # cows.png placement in logo points
ICON_SCALE = 2.12
COWS_SCALE = 1.14       # cows drawn slightly larger than in the logo so they fill the square
COWS_PIVOT = (646.156, 690.0)


def rgb(c):
    return "#%02X%02X%02X" % tuple(round(v * 255) for v in c)


def ribbon_group(d):
    out = []
    for dr in d:
        pts = []
        cmds = []
        first = True
        for it in dr["items"]:
            if it[0] == "l":
                p1, p2 = it[1], it[2]
                if first:
                    cmds.append("M%g %g" % tuple(p1))
                    first = False
                cmds.append("L%g %g" % tuple(p2))
            elif it[0] == "c":
                p1, c1, c2, p2 = it[1:5]
                if first:
                    cmds.append("M%g %g" % tuple(p1))
                    first = False
                cmds.append("C%g %g %g %g %g %g" % (*c1, *c2, *p2))
        cmds.append("Z")
        out.append((rgb(dr["fill"]), " ".join(cmds), dr["rect"]))
    return out


def flatten_band(d):
    """Yellow band polygon (logo coords, before stretch) for slot placement."""
    pts = []
    dr = d[4]
    for it in dr["items"]:
        p0, c1, c2, p3 = [tuple(q) for q in it[1:5]]
        for i in range(25):
            t = i / 25
            x = (1-t)**3*p0[0] + 3*(1-t)**2*t*c1[0] + 3*(1-t)*t*t*c2[0] + t**3*p3[0]
            y = (1-t)**3*p0[1] + 3*(1-t)**2*t*c1[1] + 3*(1-t)*t*t*c2[1] + t**3*p3[1]
            pts.append((x, y))
    return pts


def band_span(poly, x):
    ys = []
    n = len(poly)
    for i in range(n):
        (x1, y1), (x2, y2) = poly[i], poly[(i + 1) % n]
        if (x1 <= x < x2) or (x2 <= x < x1):
            ys.append(y1 + (y2 - y1) * (x - x1) / (x2 - x1))
    return min(ys), max(ys)


# ---------------------------------------------------------------- crop icons
# Each icon is drawn in a 100 x 120 box (grains: 130 x 120, x from -15), charcoal
# on the ribbon yellow, thick strokes so it survives scaling down.

def ell(cx, cy, rx, ry, rot=0, fill=CHAR):
    return f'<ellipse cx="{cx}" cy="{cy}" rx="{rx}" ry="{ry}" transform="rotate({rot} {cx} {cy})" fill="{fill}"/>'


def line(x1, y1, x2, y2, w, col=CHAR):
    return (f'<path d="M{x1} {y1} L{x2} {y2}" stroke="{col}" stroke-width="{w}" '
            f'stroke-linecap="round" fill="none"/>')


def curve(d, w, col=CHAR):
    return (f'<path d="{d}" stroke="{col}" stroke-width="{w}" stroke-linecap="round" '
            f'stroke-linejoin="round" fill="none"/>')


def shape(d, col=CHAR):
    return f'<path d="{d}" fill="{col}"/>'


def leaf(y0, side, L, R, x0=50):
    sx = lambda f: round(x0 + side * f * L, 2)
    return shape(
        f"M{x0} {y0} C{sx(0.30)} {y0-1.05*R:.2f} {sx(0.80)} {y0-1.0*R:.2f} {sx(1.0)} {y0+0.02*R:.2f} "
        f"C{sx(0.72)} {y0-0.45*R:.2f} {sx(0.30)} {y0-0.12*R:.2f} {x0} {y0+0.16*R:.2f}Z")


def icon_kernel():
    return "".join([
        shape("M50 6 C74 4 90 16 88 38 C86 60 68 82 60 104 C57 113 43 113 40 104 C32 82 14 60 12 38 C10 16 26 4 50 6Z"),
        curve("M29 28 C40 18 60 18 71 28", 6.5, YEL),
        curve("M50 44 C48 58 48 68 50 80", 6.5, YEL),
    ])


def icon_corn():
    parts = [
        curve("M50 118 L50 22", 8),
        curve("M50 24 C50 15 50 9 50 1", 4),
        curve("M50 24 C44 16 36 11 27 9", 4),
        curve("M50 24 C56 16 64 11 73 9", 4),
        leaf(112, -1, 52, 46),
        leaf(86, 1, 50, 44),
        leaf(62, -1, 46, 40),
        leaf(44, 1, 42, 34),
        # ear
        curve("M52 100 C56 96 60 94 62 92", 4),
        '<g transform="rotate(22 70 78)">',
        ell(70, 78, 10.5, 24),
        line(60.5, 70, 79.5, 70, 2.6, YEL),
        line(59.8, 79, 80.2, 79, 2.6, YEL),
        line(60.5, 88, 79.5, 88, 2.6, YEL),
        curve("M70 54 C70 47 74 43 80 41", 3.2),
        '</g>',
    ]
    return "".join(parts)


def icon_sorghum():
    parts = [
        curve("M50 118 L50 60", 7),
        shape("M50 0 C71 2 84 20 82 40 C80 56 66 66 50 68 C34 66 20 56 18 40 C16 20 29 2 50 0Z"),
    ]
    for (x, y) in [(38, 14), (50, 12), (62, 14), (30, 26), (42, 26), (58, 26), (70, 26),
                   (36, 38), (50, 38), (64, 38), (42, 50), (58, 50), (50, 60)]:
        parts.append(f'<circle cx="{x}" cy="{y}" r="3.3" fill="{YEL}"/>')
    parts += [leaf(112, -1, 50, 46), leaf(92, 1, 50, 46)]
    return "".join(parts)


def icon_grains():
    parts = []
    parts.append(curve("M50 118 C42 100 20 86 8 64", 4.5))
    parts.append(curve("M50 118 L50 56", 4.5))
    parts.append(curve("M50 118 C58 100 80 86 92 64", 4.5))
    # barley (left): compact head, many long awns
    b = ['<g transform="rotate(-8 8 64)">']
    b.append(shape("M1 64 L1 36 Q8 29 15 36 L15 64Z"))
    for y in (44, 52, 60):
        b.append(line(1, y, 15, y - 4, 2.4, YEL))
    for dx, ex in [(2, -14), (5, -6), (8, 0), (11, 6), (14, 14)]:
        b.append(line(dx, 36, dx + ex * 0.9 - 0, 36 - 30, 2.4))
    for y, dxs in [(48, -22), (58, -22)]:
        b.append(line(1, y, 1 + dxs * 0.55, y - 22, 2.2))
        b.append(line(15, y, 15 - dxs * 0.55, y - 22, 2.2))
    b.append('</g>')
    parts += b
    # wheat (centre)
    for y in (54, 43, 32, 21):
        parts.append(ell(43.5, y, 5.8, 9, -24))
        parts.append(ell(56.5, y, 5.8, 9, 24))
    parts.append(ell(50, 10, 5.4, 9.5))
    for dx in (-5, 0, 5):
        parts.append(line(50 + dx * 0.6, 3, 50 + dx * 2.2, -16, 2.2))
    # oats (right)
    o = ['<g transform="rotate(8 92 64)">']
    o.append(curve("M92 64 L92 42", 3.4))
    tips = [(74, 36), (110, 36), (80, 18), (104, 18)]
    for (ex, ey) in tips:
        o.append(curve(f"M92 42 Q{(92+ex)/2} {ey-6} {ex} {ey}", 2.4))
    o.append(curve("M92 42 L92 14", 2.4))
    for (x, y) in tips + [(92, 14)]:
        o.append(ell(x, y + 8.5, 4.6, 9))
    o.append('</g>')
    parts += o
    return "".join(parts)


def trifoliate(x, y, side):
    ang = side * 48
    g = [f'<g transform="rotate({ang} {x} {y})">']
    g.append(line(x, y, x, y - 10, 2.6))
    g.append(ell(x, y - 21, 5.8, 10.5))
    g.append(ell(x - 8.5, y - 14, 5.0, 9, -50))
    g.append(ell(x + 8.5, y - 14, 5.0, 9, 50))
    g.append('</g>')
    return "".join(g)


def icon_alfalfa():
    parts = ['<g transform="translate(50 60) scale(1.1) translate(-50 -60)">', curve("M50 118 C48 96 52 70 50 34", 4.5)]
    for y, side in [(112, -1), (96, 1), (80, -1), (64, 1), (48, -1)]:
        parts.append(trifoliate(50, y, side))
    for (x, y) in [(50, 6), (43, 11), (57, 11), (50, 17), (43, 22), (57, 22), (50, 28)]:
        parts.append(f'<circle cx="{x}" cy="{y}" r="5.2" fill="{CHAR}"/>')
    parts.append('</g>')
    return "".join(parts)


ICONS = [(icon_kernel, (12, 88)), (icon_corn, (2, 98)), (icon_sorghum, (2, 98)), (icon_grains, (-12, 112)), (icon_alfalfa, (18, 82))]


# ---------------------------------------------------------------- title
TITLE = "Simple Harvest"
TITLE_WIDTH_FRAC = 0.76     # title width as a fraction of the ribbon width (the logo's own line is 0.60)
TITLE_CLEAR = 14.0          # minimum gap between ribbon outline and letter tops, logo points
FONT_CANDIDATES = [
    "/usr/share/fonts/truetype/liberation/LiberationSerif-Regular.ttf",
    "/usr/share/fonts/liberation/LiberationSerif-Regular.ttf",
    "/Library/Fonts/Times New Roman.ttf",
    "/System/Library/Fonts/Supplemental/Times New Roman.ttf",
]


def text_path(text, size, x_center, baseline):
    """Outlines of `text` in the logo's lettering (Times-style serif, regular weight, charcoal) as an SVG path."""
    from fontTools.ttLib import TTFont
    from fontTools.pens.svgPathPen import SVGPathPen
    from fontTools.pens.transformPen import TransformPen
    font = next(p for p in FONT_CANDIDATES if os.path.exists(p))
    f = TTFont(font)
    gs, cmap, hmtx = f.getGlyphSet(), f.getBestCmap(), f["hmtx"]
    sc = size / f["head"].unitsPerEm
    names = [cmap[ord(c)] for c in text]
    width = sum(hmtx[n][0] for n in names) * sc
    pen = SVGPathPen(gs, ntos=lambda v: ("%.2f" % v).rstrip("0").rstrip("."))
    cur = x_center - width / 2
    for n in names:
        gs[n].draw(TransformPen(pen, (sc, 0, 0, -sc, cur, baseline)))
        cur += hmtx[n][0] * sc
    return pen.getCommands(), width


# ---------------------------------------------------------------- composition
def build_svg(margin, cows_b64, ribbon, tile=True, size=1024, icon_scale=1.0, tile_radius=0.2237, k=None, bold=0.0, gap=26.0, title=False):
    K_ = K if k is None else k
    poly = flatten_band(ribbon_raw)
    tile_w = size - 2 * margin
    pad = 0.045 * tile_w
    art_w = tile_w - 2 * pad
    s = art_w / 1292.312
    cx_tile = size / 2

    # art vertical extent (logo points, after stretch)
    def sy(y):
        return RIB_TOP + (y - RIB_TOP) * K_

    top = COWS_PIVOT[1] + (COWS_BOX[1] - COWS_PIVOT[1]) * COWS_SCALE
    bottom = sy(952.43)
    title_d = None
    if title:
        _, w1 = text_path(TITLE, 1.0, 0, 0)
        fsize = TITLE_WIDTH_FRAC * 1292.312 / w1
        asc, desc = 0.683 * fsize, 0.217 * fsize
        half = TITLE_WIDTH_FRAC * 1292.312 / 2
        edge = 0.0
        for i in range(0, 101):
            x = 646.156 - half + 2 * half * i / 100
            _, hi = band_span(poly, x)
            edge = max(edge, sy(hi + 7.0))
        baseline = edge + TITLE_CLEAR + asc
        title_d, _ = text_path(TITLE, fsize, 646.156, baseline)
        bottom = max(bottom, baseline + desc)
    art_h = (bottom - top) * s
    oy = size / 2 - art_h / 2 - top * s + 0.0
    ox = cx_tile - 646.156 * s

    L = []
    L.append(f'<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" '
             f'viewBox="0 0 {size} {size}" width="{size}" height="{size}">')
    L.append('<title>Simple Harvest</title>')
    L.append(f'<defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">'
             f'<stop offset="0" stop-color="{BLUE_TOP}"/><stop offset="1" stop-color="{BLUE_BOT}"/></linearGradient></defs>')
    if tile:
        L.append(f'<rect id="tile" x="{margin}" y="{margin}" width="{tile_w}" height="{tile_w}" '
                 f'rx="{tile_radius*tile_w:.1f}" fill="url(#sky)"/>')
    L.append(f'<g id="art" transform="translate({ox:.3f} {oy:.3f}) scale({s:.5f})">')
    # fold tails first (behind ribbon)
    tails = []
    for fill, path, rect in ribbon:
        pass
    # cows
    x0, y0, x1, y1 = COWS_BOX
    L.append(f'<g id="cows-scale" transform="translate({COWS_PIVOT[0]*(1-COWS_SCALE):.3f} {COWS_PIVOT[1]*(1-COWS_SCALE):.3f}) scale({COWS_SCALE})">')
    L.append(f'<image id="cows" x="{x0}" y="{y0}" width="{x1-x0}" height="{y1-y0}" '
             f'preserveAspectRatio="none" xlink:href="data:image/png;base64,{cows_b64}"/>')
    L.append('</g>')
    L.append(f'<g id="ribbon" transform="translate(0 {RIB_TOP*(1-K_):.3f}) scale(1 {K_})">')
    # logo order: tails (0..3) then band (4) then outline (5): tails behind, outline over band
    order = [0, 1, 2, 3, 4, 5]
    for i in order:
        fill, path, rect = ribbon[i]
        L.append(f'<path d="{path}" fill="{fill}"/>')
    L.append('</g>')
    if title_d:
        L.append(f'<path id="title" d="{title_d}" fill="{CHAR}"/>')
    # crop icons on the ribbon
    L.append('<g id="crops">')
    sc = ICON_SCALE * icon_scale
    wrap = (lambda g: f'<g stroke="{CHAR}" stroke-width="{bold}" stroke-linejoin="round">{g}</g>') if bold else (lambda g: g)
    total = sum((x1 - x0) * sc for _, (x0, x1) in ICONS) + gap * (len(ICONS) - 1)
    cur = 646.156 - total / 2
    for fn, (x0, x1) in ICONS:
        cx = cur - x0 * sc + 50 * sc
        mid_x = cur + (x1 - x0) * sc / 2
        lo, hi = band_span(poly, mid_x)
        mid = sy((lo + hi) / 2)
        L.append(f'<g transform="translate({cx - 50*sc:.2f} {mid - 60*sc:.2f}) scale({sc:.4f})">{wrap(fn())}</g>')
        cur += (x1 - x0) * sc + gap
    L.append('</g>')
    L.append('</g></svg>')
    return "\n".join(L)


ribbon_raw = json.load(open(HERE / "ribbon.json"))

# <= 48 px: no title (unreadable), bolder ribbon and crops
SMALL = dict(k=1.75, icon_scale=1.04, bold=7, gap=18)   # bolder ribbon + crops for <= 48 px
MARGIN_MAC = 100 / 1024      # macOS icon grid: 824 px tile inside 1024
MARGIN_TIGHT = 0.03          # windows / linux / favicon / tiny sizes


def png_bytes(im):
    b = io.BytesIO()
    im.save(b, "PNG", optimize=True)
    return b.getvalue()


def write_icns(path, images):
    """images: {ostype: PNG bytes}"""
    body = b""
    for t in ("icp4", "icp5", "icp6", "ic07", "ic08", "ic09", "ic10", "ic11", "ic12", "ic13", "ic14"):
        if t in images:
            body += t.encode() + struct.pack(">I", len(images[t]) + 8) + images[t]
    open(path, "wb").write(b"icns" + struct.pack(">I", len(body) + 8) + body)


def write_ico(path, entries):
    """entries: list of (size, PNG bytes)"""
    n = len(entries)
    head = struct.pack("<HHH", 0, 1, n)
    off = 6 + 16 * n
    dirs, data = b"", b""
    for size, png in entries:
        w = 0 if size >= 256 else size
        dirs += struct.pack("<BBBBHHII", w, w, 0, 0, 1, 32, len(png), off + len(data))
        data += png
    open(path, "wb").write(head + dirs + data)


if __name__ == "__main__":
    import cairosvg
    from PIL import Image

    ap = argparse.ArgumentParser()
    ap.add_argument("--app-build", required=True, help="app-work/build (icon.icns, icon.ico, icon.png)")
    ap.add_argument("--favicon", required=True, help="path of dist/favicon.svg")
    ap.add_argument("--master-dir", default=str(HERE), help="where simple-harvest-icon.svg/.png are written")
    ap.add_argument("--previews", default=None)
    a = ap.parse_args()
    os.makedirs(a.app_build, exist_ok=True)
    cows_png = open(HERE / "cows.png", "rb").read()
    cows = base64.b64encode(cows_png).decode()
    rib = ribbon_group(ribbon_raw)
    BIG = 1024

    def render(size, margin, small=False, bigw=BIG):
        svg = build_svg(round(BIG * margin), cows, rib, **(SMALL if small else dict(title=True)))
        png = cairosvg.svg2png(bytestring=svg.encode(), output_width=bigw, output_height=bigw)
        im = Image.open(io.BytesIO(png)).convert("RGBA")
        return im if size == bigw else im.resize((size, size), Image.LANCZOS)

    def shipped(size, tight=False):
        small = size <= 48
        margin = MARGIN_TIGHT if (tight or size <= 64) else MARGIN_MAC
        return render(size, margin, small)

    master_svg = build_svg(round(BIG * MARGIN_MAC), cows, rib, title=True)
    open(os.path.join(a.master_dir, "simple-harvest-icon.svg"), "w").write(master_svg)
    master = shipped(1024)
    master.save(os.path.join(a.master_dir, "simple-harvest-icon-1024.png"), optimize=True)

    ic = {}
    for t, sz in [("icp4", 16), ("icp5", 32), ("icp6", 64), ("ic07", 128), ("ic08", 256), ("ic09", 512),
                  ("ic10", 1024), ("ic11", 32), ("ic12", 64), ("ic13", 256), ("ic14", 512)]:
        ic[t] = png_bytes(master if sz == 1024 else shipped(sz))
    write_icns(os.path.join(a.app_build, "icon.icns"), ic)

    ico = [(sz, png_bytes(shipped(sz, tight=True))) for sz in (16, 24, 32, 48, 64, 128, 256)]
    write_ico(os.path.join(a.app_build, "icon.ico"), ico)

    shipped(512, tight=True).save(os.path.join(a.app_build, "icon.png"), optimize=True)

    small_cows = Image.open(HERE / "cows.png").convert("RGBA")
    small_cows = small_cows.resize((384, round(384 * small_cows.height / small_cows.width)), Image.LANCZOS)
    b = io.BytesIO(); small_cows.save(b, "PNG", optimize=True)
    fav = build_svg(round(BIG * MARGIN_TIGHT), base64.b64encode(b.getvalue()).decode(), rib, **SMALL)
    open(a.favicon, "w").write(fav)

    if a.previews:
        os.makedirs(a.previews, exist_ok=True)
        master.save(os.path.join(a.previews, "simple-harvest-icon-1024.png"))
        for sz in (512, 128, 32, 16):
            shipped(sz, tight=sz <= 64).save(os.path.join(a.previews, f"simple-harvest-icon-{sz}.png"))
