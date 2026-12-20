"""
Finds the example pictures (diagrams, card images, ship examples) in an XWA PDF,
saves each one as an image, and records where it sits on the page so build_data.py can
put it in the right rule entry.

    python tools/extract_figures.py pdfs/rules-reference-v1.4.6.pdf rr [--preview DIR]

Output: site/figures/<prefix>-p<page>-<n>.webp  and  data/raw/<prefix>-figures.json
A figure is a cluster of pictures, vector art and non-body text that sit close together;
its caption is the small explanatory text inside it.
"""
import json
import re
import sys
from pathlib import Path

import numpy as np
import pymupdf
from PIL import Image

from icons import icon_token

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "site" / "figures"
FOOTER_Y = 752
HEADER_Y = 30          # page-title band at the top of some pages
GAP = 10               # pieces closer than this are the same figure
DPI = 150

BODY_FONT = re.compile(r"^EurostileLTStd-(Cn|Demi|Bold|Bold-SC70|BoldCn|Demi-SC70|BoldObliq)$")
ART_FONT = re.compile(r"^(Kimberley|BankGothic|Arial)", re.I)   # fonts used inside card images
PAGE_TEXT_FONT = re.compile(r"^(Eurostile|X-WingIcons)")          # not the check marks and crosses drawn on diagrams
MARGIN = 24            # the decorative page frame lives in this band


def in_margin(r, W, H):
    return r[0] < MARGIN or r[2] > W - MARGIN or r[1] < MARGIN


def rect_union(a, b):
    return (min(a[0], b[0]), min(a[1], b[1]), max(a[2], b[2]), max(a[3], b[3]))


def near(a, b, gap=GAP):
    return not (a[2] + gap < b[0] or b[2] + gap < a[0] or a[3] + gap < b[1] or b[3] + gap < a[1])


def area(r):
    return max(0, r[2] - r[0]) * max(0, r[3] - r[1])


def underlines_text(r, lines):
    """True when a thin horizontal line lies just under (or through) a line of body text."""
    if r[3] - r[1] > 2:
        return False
    y = (r[1] + r[3]) / 2
    for t in lines:
        if t[1] <= y <= t[3] + 2.5 and min(r[2], t[2]) - max(r[0], t[0]) > 0.6 * (r[2] - r[0]):
            return True
    return False


def page_pieces(page):
    W, H = page.rect.width, page.rect.height
    text_lines = body_text_lines(page)
    pieces = []          # (rect, kind)
    for info in page.get_image_info():
        r = tuple(info["bbox"])
        if area(r) > 0.45 * W * H or area(r) < 120:          # page background / specks
            continue
        if r[1] > FOOTER_Y or r[3] < HEADER_Y or in_margin(r, W, H):
            continue
        pieces.append((r, "image"))
    for dr in page.get_drawings():
        r = tuple(dr["rect"])
        w, h = r[2] - r[0], r[3] - r[1]
        if w * h > 0.30 * W * H:                            # page frames / big panels
            continue
        if (w > 0.6 * W and h < 4) or (h > 0.6 * H and w < 4):   # long rules/lines
            continue
        # thin pointer lines (label -> diagram) are tiny in area but long: keep those,
        # but not link underlines, which sit right under a line of body text
        pointer = max(w, h) >= 10 and min(w, h) < 2 and not underlines_text(r, text_lines)
        if r[1] > FOOTER_Y or (area(r) < 40 and not pointer) or in_margin(r, W, H):
            continue
        if not dr.get("fill") and w > 150 and h > 150:     # outline boxes around text
            continue
        pieces.append((r, "art"))
    captions = []
    for bi, b in enumerate(page.get_text("dict")["blocks"]):
        for line in b.get("lines", []):
            for s in line["spans"]:
                if not s["text"].strip():
                    continue
                r = tuple(s["bbox"])
                if r[1] > FOOTER_Y:
                    continue
                # labels/captions (small text) and text inside card art belong to figures;
                # body text, bullets and inline icons (8pt and up) do not
                art_text = s["size"] < 8.0 or ART_FONT.match(s["font"])
                if art_text and not in_margin(r, W, H):
                    pieces.append((r, "text"))
                    if s["font"].startswith("Eurostile") and 7.0 <= s["size"] < 8.0:
                        captions.append((r, s["text"], bi))
                if s["font"].startswith("X-WingIcons") and 6.0 <= s["size"] < 8.5:
                    captions.append((r, "".join(icon_token(ord(ch)) if ord(ch) > 0xE000 else ch for ch in s["text"]), bi))
    # body text lines: real figures never sit on top of them (shadows/backdrops do)
    body_lines = []
    for b in page.get_text("dict")["blocks"]:
        for line in b.get("lines", []):
            spans = [sp for sp in line["spans"] if sp["text"].strip()]
            if spans and BODY_FONT.match(spans[0]["font"]) and spans[0]["size"] >= 8.0 and len(line_text(line)) > 12 and line["bbox"][2] - line["bbox"][0] >= 170:
                body_lines.append(tuple(line["bbox"]))

    def covers_text(r):
        hit = 0
        for t in body_lines:
            ix = max(0, min(r[2], t[2]) - max(r[0], t[0])) * max(0, min(r[3], t[3]) - max(r[1], t[1]))
            if ix > 0.5 * area(t):
                hit += 1
                if hit >= 1:
                    return True
        return False
    pieces = [(r, k) for r, k in pieces if k == "text" or not covers_text(r)]
    return pieces, captions


def line_text(line):
    return "".join(sp["text"] for sp in line["spans"]).strip()


def cluster(pieces):
    boxes = []
    for r, kind in pieces:
        boxes.append([r, {kind}])
    changed = True
    while changed:
        changed = False
        out = []
        while boxes:
            r, kinds = boxes.pop()
            merged = True
            while merged:
                merged = False
                for other in boxes[:]:
                    if near(r, other[0]):
                        r = rect_union(r, other[0])
                        kinds |= other[1]
                        boxes.remove(other)
                        merged = changed = True
            out.append([r, kinds])
        boxes = out
    # a real figure has a picture or vector art, and is not tiny
    return [r for r, kinds in boxes if (kinds & {"image", "art"}) and (r[2] - r[0]) > 45 and (r[3] - r[1]) > 35]


def body_text_lines(page):
    out = []
    for b in page.get_text("dict")["blocks"]:
        for line in b.get("lines", []):
            spans = [sp for sp in line["spans"] if sp["text"].strip()]
            if spans and BODY_FONT.match(spans[0]["font"]) and spans[0]["size"] >= 8.0 and len(line_text(line)) > 3:
                out.append(tuple(line["bbox"]))
    return out


def trim(r, lines):
    """Pull a figure's top/bottom edge in past body-text lines that only clip its edge."""
    r = list(r)
    for _ in range(40):
        moved = False
        for t in lines:
            ov = min(r[2], t[2]) - max(r[0], t[0])
            if ov <= 0.5 * (t[2] - t[0]):
                continue
            cy = (t[1] + t[3]) / 2
            # a line straddling the top or bottom edge: move the edge clear of it
            if t[1] < r[1] < t[3] and cy < r[1]:
                r[1] = t[3] + 1; moved = True; continue
            if t[1] < r[3] < t[3] and cy > r[3]:
                r[3] = t[1] - 1; moved = True; continue
            if not (r[1] <= cy <= r[3]):
                continue
            h = r[3] - r[1]
            if cy - r[1] < 0.3 * h:
                r[1] = t[3] + 1; moved = True
            elif r[3] - cy < 0.3 * h:
                r[3] = t[1] - 1; moved = True
        if not moved:
            break
    return tuple(r)


def caption_for(r, captions):
    """Descriptive captions only (sentences); a picture's labels ("Action Bar") stay in the picture."""
    inside = []
    for cr, text, bi in captions:
        cx, cy = (cr[0] + cr[2]) / 2, (cr[1] + cr[3]) / 2
        if r[0] - 2 <= cx <= r[2] + 2 and r[1] - 2 <= cy <= r[3] + 2:
            inside.append((cy, cr[0], text))
    # group into visual lines (centers within 3pt), then read each line left to right
    rows = []
    for cy, x, text in sorted(inside):
        if rows and abs(rows[-1][0] - cy) < 3:
            rows[-1][1].append((x, text))
        else:
            rows.append([cy, [(x, text)]])
    words = [t for _, row in rows for _, t in sorted(row)]
    t = re.sub(r"\s+", " ", " ".join(words)).strip()
    t = re.sub(r"\s+([.,)\]])", r"\1", t)
    return t if re.search(r"[a-z]\.(\s|$)|\)\.", t) and len(t.split()) >= 4 else ""


def without_body_text(page):
    """Remove body-size text (paragraphs, bullets, headings) from this copy of the page, so it can't show
    up in a picture's crop. Captions, labels and card art keep their text; pictures and line art are untouched."""
    for b in page.get_text("dict")["blocks"]:
        for line in b.get("lines", []):
            for s in line["spans"]:
                if not s["text"].strip() or s["size"] < 8.0 or not PAGE_TEXT_FONT.match(s["font"]):
                    continue
                x0, y0, x1, y1 = s["bbox"]
                mid, h = (y0 + y1) / 2, (y1 - y0) * 0.2          # a thin band: never reaches the lines above or below
                page.add_redact_annot(pymupdf.Rect(x0, mid - h, x1, mid + h), fill=False)
    page.apply_redactions(images=pymupdf.PDF_REDACT_IMAGE_NONE, graphics=pymupdf.PDF_REDACT_LINE_ART_NONE)


def components(mask):
    """Connected areas of a True/False picture -> [(x0, y0, x1, y1, [(y, start, stop), ...])]."""
    runs, parent, above = [], [], []
    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i
    for y, row in enumerate(mask):
        edges = np.flatnonzero(np.diff(np.concatenate(([0], row.astype(np.int8), [0]))))
        here = []
        for s, e in zip(edges[::2].tolist(), edges[1::2].tolist()):
            i = len(runs)
            runs.append((y, s, e)); parent.append(i); here.append(i)
            for j in above:                                     # touching a run on the row above (or diagonally)
                if runs[j][1] <= e and runs[j][2] >= s:
                    parent[find(i)] = find(j)
        above = here
    groups = {}
    for i, run in enumerate(runs):
        groups.setdefault(find(i), []).append(run)
    return [(min(r[1] for r in g), g[0][0], max(r[2] for r in g), g[-1][0] + 1, g) for g in groups.values()]


def trim_edges(img, pad=8):
    """Crop to the picture itself: leaves out pieces of the page's own frame, panel borders and shadows that
    touch the edge of the crop, and link underlines. Returns the image unchanged when nothing is left over."""
    a = np.asarray(img.convert("L")).astype(int)
    h, w = a.shape
    values, counts = np.unique(a[a > 225], return_counts=True)
    if not len(values):
        return img                                              # dark picture right up to its edges
    bg = values[counts.argmax()]
    keep = []
    for x0, y0, x1, y1, runs in components(abs(a - bg) > 12):
        cw, ch = x1 - x0, y1 - y0
        at_edge = x0 == 0 or y0 == 0 or x1 == w or y1 == h
        if at_edge and (cw <= 5 or ch <= 5 or min(a[y, s:e].min() for y, s, e in runs) > 190):   # frame line or faint shadow
            continue
        if ch <= 3 and cw > 12 or sum(e - s for _, s, e in runs) < 6:                            # underline, speck
            continue
        keep.append((x0, y0, x1, y1))
    if not keep:
        return img
    x0, y0 = min(k[0] for k in keep), min(k[1] for k in keep)
    x1, y1 = max(k[2] for k in keep), max(k[3] for k in keep)
    return img.crop((max(0, x0 - pad), max(0, y0 - pad), min(w, x1 + pad), min(h, y1 + pad)))


def main():
    pdf, prefix = sys.argv[1], sys.argv[2]
    preview = sys.argv[sys.argv.index("--preview") + 1] if "--preview" in sys.argv else None
    pages = None
    if "--pages" in sys.argv:
        a, b = sys.argv[sys.argv.index("--pages") + 1].split("-")
        pages = range(int(a), int(b) + 1)
    doc, clean = pymupdf.open(pdf), pymupdf.open(pdf)
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    # hand fixes (data/figures-curated.json): dropFigure = files that aren't real figures,
    # figureBox = file -> [x0, y0, x1, y1] in PDF points when the automatic crop catches stray text
    cur_path = ROOT / "data" / "figures-curated.json"
    cur = json.loads(cur_path.read_text(encoding="utf-8")) if cur_path.exists() else {}
    drop, fixed_box = set(cur.get("dropFigure", [])), cur.get("figureBox", {})
    keep_text = set(cur.get("keepText", []))            # pictures whose own captions or headings are body-size
    figures = []
    for pno, page in enumerate(doc, start=1):
        if pages and pno not in pages:
            continue
        pieces, captions = page_pieces(page)
        page_lines = body_text_lines(page)
        drawn = clean[pno - 1]
        without_body_text(drawn)
        boxes = sorted((trim(b, page_lines) for b in cluster(pieces)),
                       key=lambda r: (0 if r[0] < 296 else 1, r[1]))
        boxes = [b for b in boxes if b[3] - b[1] > 35]
        named = [(f"{prefix}-p{pno}-{i}.webp", r) for i, r in enumerate(boxes, start=1)]
        # figureBox can also name pictures the automatic crop doesn't find (it gives their place on the page)
        named += [(n, tuple(b)) for n, b in fixed_box.items()
                  if n.startswith(f"{prefix}-p{pno}-") and n not in dict(named)]
        for name, r in named:
            if name in drop:
                (OUT_DIR / name).unlink(missing_ok=True)
                continue
            if name in fixed_box:
                r = tuple(fixed_box[name])
            # a little breathing room around the picture, but never into a neighboring text line
            pad_top = pad_bottom = 0 if name in fixed_box else 4
            for t in page_lines:
                if min(r[2], t[2]) - max(r[0], t[0]) <= 0:
                    continue
                if t[3] <= r[1]:
                    pad_top = min(pad_top, max(0, r[1] - t[3] - 0.5))
                if t[1] >= r[3]:
                    pad_bottom = min(pad_bottom, max(0, t[1] - r[3] - 0.5))
            side = 0 if name in fixed_box else 4
            clip = pymupdf.Rect(max(0, r[0] - side), max(0, r[1] - pad_top),
                                min(page.rect.width, r[2] + side), r[3] if name in fixed_box else min(FOOTER_Y, r[3] + pad_bottom))
            pix = (page if name in keep_text else drawn).get_pixmap(dpi=DPI, clip=clip, alpha=False)
            if pix.width < 20 or pix.height < 20:
                continue
            img = trim_edges(Image.frombytes("RGB", (pix.width, pix.height), pix.samples))
            img.save(OUT_DIR / name, "WEBP", quality=82, method=6)
            col = 0 if r[0] < 296 else 1
            full = r[0] < 296 and r[2] > 316
            figures.append({"file": name, "page": pno, "bbox": [round(v, 1) for v in r],
                            "col": col, "fullWidth": full, "caption": cur.get("caption", {}).get(name) or caption_for(r, captions),
                            "w": img.width, "h": img.height})
        if preview:
            pix = page.get_pixmap(dpi=60)
            img = Image.frombytes("RGB", (pix.width, pix.height), pix.samples)
            from PIL import ImageDraw
            d = ImageDraw.Draw(img)
            s = 60 / 72
            for r in boxes:
                d.rectangle([r[0] * s, r[1] * s, r[2] * s, r[3] * s], outline=(255, 0, 0), width=2)
            img.save(Path(preview) / f"{prefix}-p{pno}-boxes.png")
    out = ROOT / "data" / "raw" / f"{prefix}-figures.json"
    out.write_text(json.dumps(figures, ensure_ascii=False, indent=1), encoding="utf-8")
    total = sum((OUT_DIR / f["file"]).stat().st_size for f in figures)
    print(f"{len(figures)} figures, {total / 1e6:.1f} MB -> {OUT_DIR}")


if __name__ == "__main__":
    main()
