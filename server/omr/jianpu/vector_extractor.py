from __future__ import annotations

import re
from typing import Optional

import pymupdf as fitz

from .models import DetectedNoteAtom, MusicRow, PageExtraction, PageHeaderHints

KEY_RE = re.compile(r"((?:1|6)\s*=\s*[#♯b♭]?[A-Ga-g][#♯b♭]?)(?:\s*(?:maj|major|min|minor|m))?", re.IGNORECASE)
TIME_RE = re.compile(r"\b(\d{1,2})\s*/\s*(2|4|8|16)\b")
TEMPO_RE = re.compile(r"(?:[♩♪q]\s*=\s*|BPM\s*[:=]?\s*|tempo\s*[:=]?\s*)(\d{2,3})", re.IGNORECASE)
CHORD_RE = re.compile(r"^[A-G][#b♯♭]?(?:m|maj|min|dim|aug|sus|add)?\d*(?:/[A-G][#b♯♭]?)?$")
CJK_RE = re.compile(r"[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]")


def _is_cjk_or_lyric_line(text: str) -> bool:
    stripped = text.strip()
    if not stripped:
        return True
    cjk_count = len(CJK_RE.findall(stripped))
    digit_count = sum(1 for c in stripped if c in "01234567")
    if cjk_count >= 2 and cjk_count >= digit_count:
        return True
    # Pure English lyrics or chord-symbol line (e.g. "C   Am7   F   G7")
    words = stripped.split()
    if words and digit_count == 0:
        if all(CHORD_RE.match(w) for w in words):
            return True
        if sum(1 for c in stripped if c.isalpha()) >= 3:
            return True
    return False


def _extract_header_from_spans(
    spans: list[dict],
    page_w: float,
    page_h: float,
    is_first_page: bool,
) -> PageHeaderHints:
    hints = PageHeaderHints()
    top_limit = page_h * (0.24 if is_first_page else 0.12)
    top_spans = [s for s in spans if s["y0"] < top_limit and s["text"].strip()]
    if not top_spans:
        return hints

    full_top = " ".join(s["text"].strip() for s in sorted(top_spans, key=lambda x: (round(x["y0"] / 8), x["x0"])))

    km = KEY_RE.search(full_top)
    if km:
        hints.key = re.sub(r"\s+", "", km.group(1)).replace("♯", "#").replace("♭", "b")

    tm = TIME_RE.search(full_top)
    if tm:
        hints.time_sig = f"{tm.group(1)}/{tm.group(2)}"

    bm = TEMPO_RE.search(full_top)
    if bm:
        val = int(bm.group(1))
        if 20 <= val <= 360:
            hints.tempo = val

    # Stacked fraction time signature (e.g. "4" directly above "4" near key signature)
    if not hints.time_sig:
        small_nums = [
            s for s in top_spans
            if s["text"].strip() in {"2", "3", "4", "6", "8", "9", "12"}
            and s["x0"] < page_w * 0.45
        ]
        for a in small_nums:
            ax = (a["x0"] + a["x1"]) * 0.5
            for b in small_nums:
                if a is b:
                    continue
                bx = (b["x0"] + b["x1"]) * 0.5
                if abs(ax - bx) <= max(10.0, a["h"] * 0.9) and 0 < b["y0"] - a["y0"] <= a["h"] * 2.2:
                    if b["text"].strip() in {"2", "4", "8", "16"}:
                        hints.time_sig = f"{a['text'].strip()}/{b['text'].strip()}"
                        break
            if hints.time_sig:
                break

    if is_first_page:
        # Pick largest centered text span in top 16% as title
        title_candidates = [
            s for s in top_spans
            if s["y0"] < page_h * 0.16
            and not KEY_RE.search(s["text"])
            and not TIME_RE.search(s["text"])
            and not TEMPO_RE.search(s["text"])
            and len(s["text"].strip()) >= 2
        ]
        if title_candidates:
            best = max(title_candidates, key=lambda s: (s["size"], -abs((s["x0"] + s["x1"]) * 0.5 - page_w * 0.5)))
            if best["size"] >= 13.0:
                hints.title = best["text"].strip()[:60]

    return hints


def extract_vector_page(page: fitz.Page, page_index: int) -> Optional[PageExtraction]:
    """
    Attempts high-precision vector extraction from a digital PDF page using PyMuPDF.
    Returns None if the page lacks sufficient vector text (signaling fallback to raster OCR).
    """
    raw = page.get_text("rawdict")
    page_w = float(page.rect.width)
    page_h = float(page.rect.height)

    chars: list[dict] = []
    spans: list[dict] = []

    for block in raw.get("blocks", []):
        if block.get("type") != 0:
            continue
        for line in block.get("lines", []):
            for span in line.get("spans", []):
                sb = span.get("bbox", (0, 0, 0, 0))
                stext = "".join(c.get("c", "") for c in span.get("chars", []))
                if stext.strip():
                    spans.append({
                        "text": stext,
                        "x0": sb[0],
                        "y0": sb[1],
                        "x1": sb[2],
                        "y1": sb[3],
                        "h": max(1.0, sb[3] - sb[1]),
                        "size": float(span.get("size", sb[3] - sb[1])),
                    })
                for c in span.get("chars", []):
                    ch = c.get("c", "")
                    if not ch or ch.isspace():
                        continue
                    cb = c.get("bbox", (0, 0, 0, 0))
                    cw = cb[2] - cb[0]
                    ch_h = cb[3] - cb[1]
                    if cw <= 0 or ch_h <= 0:
                        continue
                    chars.append({
                        "c": ch,
                        "x0": cb[0],
                        "y0": cb[1],
                        "x1": cb[2],
                        "y1": cb[3],
                        "xc": (cb[0] + cb[2]) * 0.5,
                        "yc": (cb[1] + cb[3]) * 0.5,
                        "w": cw,
                        "h": ch_h,
                        "size": float(span.get("size", ch_h)),
                    })

    # Need enough vector note digits to consider this a vector Jianpu page
    digit_chars = [c for c in chars if c["c"] in "01234567" and c["y0"] > page_h * 0.08]
    if len(digit_chars) < 6:
        return None

    header = _extract_header_from_spans(spans, page_w, page_h, page_index == 0)

    # Extract vector drawing primitives (lines, rectangles, curves)
    h_lines: list[tuple[float, float, float, float]] = []  # (x0, x1, y, thickness)
    v_lines: list[tuple[float, float, float, float]] = []  # (x, y0, y1, thickness)
    dots_vec: list[tuple[float, float, float]] = []  # (xc, yc, r)
    arcs_vec: list[tuple[float, float, float, float]] = []  # (x0, x1, y_top, y_bot)

    for d in page.get_drawings():
        rect = d.get("rect")
        if rect is None:
            continue
        rx0, ry0, rx1, ry1 = float(rect.x0), float(rect.y0), float(rect.x1), float(rect.y1)
        rw, rh = rx1 - rx0, ry1 - ry0
        items = d.get("items", [])

        has_curve = any(it[0] == "c" for it in items)
        if has_curve and rw > 10 and rh > 2 and rh < 25 and rw > rh * 1.4:
            arcs_vec.append((rx0, rx1, ry0, ry1))
            continue

        if rw <= 5.0 and rh <= 5.0 and rw >= 0.6 and rh >= 0.6:
            dots_vec.append(((rx0 + rx1) * 0.5, (ry0 + ry1) * 0.5, max(rw, rh) * 0.5))
            continue

        if rw >= 4.0 and rh <= 3.5 and rw > rh * 2.2:
            h_lines.append((rx0, rx1, (ry0 + ry1) * 0.5, max(0.5, rh)))
        elif rh >= 7.0 and rw <= 5.0 and rh > rw * 2.0:
            v_lines.append(((rx0 + rx1) * 0.5, ry0, ry1, max(0.5, rw)))
        else:
            # Inspect individual line segments inside compound paths
            for it in items:
                if it[0] == "l":
                    p1, p2 = it[1], it[2]
                    dx, dy = abs(p2.x - p1.x), abs(p2.y - p1.y)
                    if dx >= 4.0 and dy <= 1.5:
                        h_lines.append((min(p1.x, p2.x), max(p1.x, p2.x), (p1.y + p2.y) * 0.5, 1.0))
                    elif dy >= 7.0 and dx <= 1.5:
                        v_lines.append(((p1.x + p2.x) * 0.5, min(p1.y, p2.y), max(p1.y, p2.y), 1.0))

    # Estimate typical note digit height (ignore huge titles and tiny page numbers)
    heights = sorted(c["h"] for c in digit_chars if 6.0 <= c["h"] <= 36.0)
    median_h = heights[len(heights) // 2] if heights else 14.0

    # Cluster spans into text lines to identify and exclude lyric / header / footer lines
    span_rows: list[list[dict]] = []
    for sp in sorted(spans, key=lambda s: (s["y0"], s["x0"])):
        yc = (sp["y0"] + sp["y1"]) * 0.5
        placed = False
        for sr in span_rows:
            syc = sum((x["y0"] + x["y1"]) * 0.5 for x in sr) / len(sr)
            if abs(yc - syc) <= median_h * 0.65:
                sr.append(sp)
                placed = True
                break
        if not placed:
            span_rows.append([sp])

    lyric_y_bands: list[tuple[float, float]] = []
    inline_directives: list[tuple[float, Optional[str], Optional[str], Optional[int]]] = []

    top_header_cut = page_h * (0.17 if page_index == 0 else 0.08)
    for sr in span_rows:
        y0 = min(x["y0"] for x in sr)
        y1 = max(x["y1"] for x in sr)
        row_text = " ".join(x["text"].strip() for x in sorted(sr, key=lambda s: s["x0"]))
        if y1 < top_header_cut and (KEY_RE.search(row_text) or TIME_RE.search(row_text) or TEMPO_RE.search(row_text)):
            lyric_y_bands.append((y0 - 2, y1 + 2))
            continue
        if y0 >= top_header_cut:
            km = KEY_RE.search(row_text)
            tm = TIME_RE.search(row_text)
            bm = TEMPO_RE.search(row_text)
            if (km or tm or bm) and sum(1 for c in row_text if c in "01234567") <= 6:
                inline_directives.append((
                    (y0 + y1) * 0.5,
                    re.sub(r"\s+", "", km.group(1)).replace("♯", "#").replace("♭", "b") if km else None,
                    f"{tm.group(1)}/{tm.group(2)}" if tm else None,
                    int(bm.group(1)) if bm and 20 <= int(bm.group(1)) <= 360 else None,
                ))
        if _is_cjk_or_lyric_line(row_text):
            lyric_y_bands.append((y0 - 2, y1 + 2))

    # Filter note digit candidates (exclude header, footer, lyric bands)
    note_digits: list[dict] = []
    for c in digit_chars:
        if c["y0"] < top_header_cut and page_index == 0:
            continue
        if c["y0"] > page_h * 0.94:
            continue
        if any(by0 <= c["yc"] <= by1 for by0, by1 in lyric_y_bands):
            continue
        if c["h"] < median_h * 0.55 or c["h"] > median_h * 1.85:
            continue
        note_digits.append(c)

    if len(note_digits) < 4:
        return None

    # Cluster note digits into horizontal music rows (allow vertical chord stacking within 2.1*median_h?
    # First cluster tightly at 0.75*median_h, then merge stacked-chord sub-rows if x-overlap is high)
    raw_clusters: list[list[dict]] = []
    for d in sorted(note_digits, key=lambda c: (c["yc"], c["xc"])):
        placed = False
        for cl in raw_clusters:
            cyc = sum(x["yc"] for x in cl) / len(cl)
            if abs(d["yc"] - cyc) <= median_h * 0.75:
                cl.append(d)
                placed = True
                break
        if not placed:
            raw_clusters.append([d])

    # Discard tiny clusters (e.g. lone page number or triplet marker '3' floating above a bar)
    music_clusters = [cl for cl in raw_clusters if len(cl) >= 3]
    if not music_clusters:
        return None

    music_clusters.sort(key=lambda cl: sum(x["yc"] for x in cl) / len(cl))

    # Merge closely stacked sub-rows belonging to vertical chords inside the same staff
    merged_clusters: list[list[dict]] = []
    for cl in music_clusters:
        if merged_clusters:
            prev = merged_clusters[-1]
            prev_yc = sum(x["yc"] for x in prev) / len(prev)
            cur_yc = sum(x["yc"] for x in cl) / len(cl)
            # Check if most digits in cur share x-positions with prev and vertical gap is very small (< 1.55 * median_h)
            if 0 < cur_yc - prev_yc <= median_h * 1.55:
                aligned = sum(
                    1 for c in cl if any(abs(c["xc"] - p["xc"]) <= median_h * 0.65 for p in prev)
                )
                if aligned >= max(2, int(len(cl) * 0.65)) and len(cl) <= len(prev):
                    prev.extend(cl)
                    continue
        merged_clusters.append(cl)

    rows: list[MusicRow] = []

    for cl in merged_clusters:
        y_top = min(c["y0"] for c in cl)
        y_bot = max(c["y1"] for c in cl)
        y_center = sum(c["yc"] for c in cl) / len(cl)
        x_left = min(c["x0"] for c in cl)
        x_right = max(c["x1"] for c in cl)
        row_h = max(median_h, y_bot - y_top)

        # Group vertically stacked chord digits at same x
        cl_sorted = sorted(cl, key=lambda c: (c["xc"], c["yc"]))
        columns: list[list[dict]] = []
        for d in cl_sorted:
            if columns and abs(d["xc"] - columns[-1][0]["xc"]) <= median_h * 0.52:
                columns[-1].append(d)
            else:
                columns.append([d])

        atoms: list[DetectedNoteAtom] = []

        # Text accidentals, dots, dashes, barlines near this row
        row_band_chars = [
            c for c in chars
            if (y_top - median_h * 1.35) <= c["yc"] <= (y_bot + median_h * 1.65)
            and (x_left - median_h * 3.0) <= c["xc"] <= (x_right + median_h * 3.0)
        ]

        # Build note/rest/chord atoms
        for col in columns:
            col.sort(key=lambda c: c["yc"])
            rep = col[0]
            cx = sum(c["xc"] for c in col) / len(col)
            top_y = min(c["y0"] for c in col)
            bot_y = max(c["y1"] for c in col)
            col_w = max(c["x1"] for c in col) - min(c["x0"] for c in col)

            # Count underlines below bot_y
            underlines_y: list[float] = []
            for lx0, lx1, ly, _ in h_lines:
                if (bot_y - 1.5) <= ly <= (bot_y + median_h * 1.15) and (lx0 - 2.0) <= cx <= (lx1 + 2.0):
                    if all(abs(ly - uy) > 1.8 for uy in underlines_y):
                        underlines_y.append(ly)
            # Also check '_' text character under digit
            for ch in row_band_chars:
                if ch["c"] == "_" and abs(ch["xc"] - cx) <= median_h * 0.7 and bot_y - 2 <= ch["yc"] <= bot_y + median_h:
                    if all(abs(ch["yc"] - uy) > 1.8 for uy in underlines_y):
                        underlines_y.append(ch["yc"])
            underlines = min(3, len(underlines_y))
            underline_bot = max(underlines_y) if underlines_y else bot_y

            # Count octave dots above top_y and below underline_bot
            dot_positions: list[tuple[float, float]] = list((dx, dy) for dx, dy, _ in dots_vec)
            for ch in row_band_chars:
                if ch["c"] in {".", "·", "•", "∙", "●", "˙", "▪"}:
                    dot_positions.append((ch["xc"], ch["yc"]))

            above_dots = [
                dy for dx, dy in dot_positions
                if abs(dx - cx) <= median_h * 0.55 and (top_y - median_h * 1.25) <= dy <= (top_y + 1.0)
            ]
            below_dots = [
                dy for dx, dy in dot_positions
                if abs(dx - cx) <= median_h * 0.55 and (underline_bot + 1.0) <= dy <= (underline_bot + median_h * 1.35)
            ]
            # Deduplicate close dots
            def _dedup_y(ys: list[float]) -> int:
                ys_s = sorted(ys)
                kept: list[float] = []
                for yv in ys_s:
                    if not kept or yv - kept[-1] > max(1.8, median_h * 0.14):
                        kept.append(yv)
                return min(2, len(kept))

            oct_offset = _dedup_y(above_dots) - _dedup_y(below_dots)

            # Rhythm dots immediately to the right at midline height
            rhythm_dots = [
                dx for dx, dy in dot_positions
                if (min(c["x0"] for c in col) + col_w * 0.6) < dx <= (max(c["x1"] for c in col) + median_h * 0.9)
                and (top_y + row_h * 0.15) <= dy <= (bot_y + 2.0)
            ]
            rhythm_dot_count = min(2, len({round(dx / 2.5) for dx in rhythm_dots}))

            # Find accidental for each pitch in column
            pitches: list[tuple[int, str, int]] = []
            for d in col:
                deg = int(d["c"])
                acc = ""
                for ch in row_band_chars:
                    if ch["c"] in {"#", "♯", "b", "♭", "♮"}:
                        if (d["x0"] - median_h * 1.15) <= ch["xc"] <= (d["x0"] + 2.0):
                            if (d["y0"] - median_h * 0.6) <= ch["yc"] <= (d["y1"] + median_h * 0.2):
                                acc = "#" if ch["c"] in {"#", "♯"} else ("b" if ch["c"] in {"b", "♭"} else "=")
                                break
                pitches.append((deg, acc, oct_offset))

            if len(pitches) == 1 and pitches[0][0] == 0:
                atoms.append(DetectedNoteAtom(
                    kind="rest",
                    x=cx,
                    y=y_center,
                    w=col_w,
                    h=bot_y - top_y,
                    degree=0,
                    underlines=underlines,
                    dots=rhythm_dot_count,
                ))
            else:
                valid_pitches = [p for p in pitches if p[0] > 0]
                if not valid_pitches:
                    continue
                atoms.append(DetectedNoteAtom(
                    kind="note",
                    x=cx,
                    y=y_center,
                    w=col_w,
                    h=bot_y - top_y,
                    degree=valid_pitches[0][0],
                    accidental=valid_pitches[0][1],
                    octave_offset=valid_pitches[0][2],
                    underlines=underlines,
                    dots=rhythm_dot_count,
                    chord_degrees=valid_pitches if len(valid_pitches) > 1 else [],
                ))

        # Prolongation dashes '-' (text chars or midline horizontal vector segments)
        for ch in row_band_chars:
            if ch["c"] in {"-", "–", "—", "−"} and (y_top - 2) <= ch["yc"] <= (y_bot + 2):
                atoms.append(DetectedNoteAtom(kind="dash", x=ch["xc"], y=ch["yc"], w=ch["w"], h=ch["h"]))
        for lx0, lx1, ly, _ in h_lines:
            lw = lx1 - lx0
            if (y_top + row_h * 0.15) <= ly <= (y_bot - row_h * 0.12) and (median_h * 0.35) <= lw <= (median_h * 1.8):
                mid_x = (lx0 + lx1) * 0.5
                if not any(abs(a.x - mid_x) < median_h * 0.45 for a in atoms):
                    atoms.append(DetectedNoteAtom(kind="dash", x=mid_x, y=ly, w=lw, h=2.0))

        # Barlines (text '|' or vertical drawing lines spanning row height)
        bar_xs: list[tuple[float, float]] = []  # (x, thickness)
        for ch in row_band_chars:
            if ch["c"] == "|" and ch["h"] >= median_h * 0.75:
                bar_xs.append((ch["xc"], max(1.0, ch["w"])))
        for vx, vy0, vy1, vw in v_lines:
            overlap = min(vy1, y_bot + median_h * 0.4) - max(vy0, y_top - median_h * 0.4)
            if overlap >= median_h * 0.75 and (x_left - median_h * 2.5) <= vx <= (x_right + median_h * 2.5):
                bar_xs.append((vx, vw))

        # Cluster close barlines into single / double / repeat barlines
        bar_xs.sort(key=lambda b: b[0])
        bar_groups: list[list[tuple[float, float]]] = []
        for bx, bw in bar_xs:
            if bar_groups and bx - bar_groups[-1][-1][0] <= median_h * 0.55:
                bar_groups[-1].append((bx, bw))
            else:
                bar_groups.append([(bx, bw)])

        for bg in bar_groups:
            gx = sum(b[0] for b in bg) / len(bg)
            # Check for repeat dots near left or right of barline group
            left_dots = [
                dy for dx, dy, _ in dots_vec
                if (gx - median_h * 0.95) <= dx < (gx - 1.0) and (y_top - 2) <= dy <= (y_bot + 2)
            ]
            right_dots = [
                dy for dx, dy, _ in dots_vec
                if (gx + 1.0) < dx <= (gx + median_h * 0.95) and (y_top - 2) <= dy <= (y_bot + 2)
            ]
            # Also check ':' text char
            for ch in row_band_chars:
                if ch["c"] == ":" and (y_top - 2) <= ch["yc"] <= (y_bot + 2):
                    if (gx - median_h * 0.95) <= ch["xc"] < gx:
                        left_dots.extend([ch["y0"], ch["y1"]])
                    elif gx < ch["xc"] <= (gx + median_h * 0.95):
                        right_dots.extend([ch["y0"], ch["y1"]])

            has_l = len(left_dots) >= 2
            has_r = len(right_dots) >= 2
            if has_l and has_r:
                bkind = "repeat_both"
            elif has_r:
                bkind = "repeat_start"
            elif has_l:
                bkind = "repeat_end"
            elif len(bg) >= 2:
                bkind = "double_bar"
            else:
                bkind = "barline"

            atoms.append(DetectedNoteAtom(kind=bkind, x=gx, y=y_center, w=2.0, h=row_h))

        atoms.sort(key=lambda a: a.x)

        # Attach ties from curved vector arcs above the row spanning two notes of same pitch
        note_atoms = [a for a in atoms if a.kind == "note"]
        for ax0, ax1, ay0, ay1 in arcs_vec:
            if (y_top - median_h * 1.8) <= ay1 <= (y_top + median_h * 0.6):
                start_n = min(note_atoms, key=lambda a: abs(a.x - ax0), default=None)
                end_n = min(note_atoms, key=lambda a: abs(a.x - ax1), default=None)
                if (
                    start_n is not None
                    and end_n is not None
                    and start_n is not end_n
                    and abs(start_n.x - ax0) <= median_h * 1.1
                    and abs(end_n.x - ax1) <= median_h * 1.1
                    and start_n.degree == end_n.degree
                    and start_n.octave_offset == end_n.octave_offset
                ):
                    start_n.tie_out = True

        # Attach nearest inline directive sitting just above this row
        row_obj = MusicRow(
            y_center=y_center,
            y_top=y_top,
            y_bottom=y_bot,
            x_left=x_left,
            x_right=x_right,
            atoms=atoms,
        )
        for dy, ikey, itime, itempo in inline_directives:
            if 0 < y_top - dy <= median_h * 3.5:
                if ikey:
                    row_obj.inline_key = ikey
                if itime:
                    row_obj.inline_time = itime
                if itempo:
                    row_obj.inline_tempo = itempo

        rows.append(row_obj)

    # Detect two-hand piano pairs via left-side tall vertical connectors/braces
    _pair_two_hand_rows(rows, v_lines, median_h)

    return PageExtraction(
        page_index=page_index,
        source_kind="vector",
        width=page_w,
        height=page_h,
        header=header,
        rows=rows,
    )


def _pair_two_hand_rows(
    rows: list[MusicRow],
    v_lines: list[tuple[float, float, float, float]],
    median_h: float,
) -> None:
    """Marks paired upper/lower rows connected by a brace/connector line on the left margin as RH/LH."""
    if len(rows) < 2:
        return

    used = set()
    sys_id = 0
    for i in range(len(rows) - 1):
        if i in used:
            continue
        r1, r2 = rows[i], rows[i + 1]
        gap = r2.y_top - r1.y_bottom
        if gap < 0 or gap > median_h * 8.0:
            continue

        left_x = min(r1.x_left, r2.x_left)
        # Check if a tall vertical connector line spans both rows near left_x
        has_connector = any(
            (left_x - median_h * 3.5) <= vx <= (left_x + median_h * 0.8)
            and vy0 <= (r1.y_center + median_h * 0.5)
            and vy1 >= (r2.y_center - median_h * 0.5)
            for vx, vy0, vy1, _ in v_lines
        )

        # Or check if barlines align tightly across both rows AND gap is smaller than next gap
        b1 = [a.x for a in r1.atoms if a.kind in {"barline", "double_bar", "repeat_start", "repeat_end", "repeat_both"}]
        b2 = [a.x for a in r2.atoms if a.kind in {"barline", "double_bar", "repeat_start", "repeat_end", "repeat_both"}]
        matched_bars = 0
        if len(b1) >= 2 and len(b2) >= 2:
            matched_bars = sum(1 for x1 in b1 if any(abs(x1 - x2) <= median_h * 0.9 for x2 in b2))

        next_gap = (rows[i + 2].y_top - r2.y_bottom) if i + 2 < len(rows) else gap * 1.6
        tight_pair = matched_bars >= 2 and gap < next_gap * 0.82

        if has_connector or tight_pair:
            r1.hand = "rh"
            r2.hand = "lh"
            r1.system_group = sys_id
            r2.system_group = sys_id
            used.add(i)
            used.add(i + 1)
            sys_id += 1
