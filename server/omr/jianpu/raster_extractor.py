from __future__ import annotations

import re
import shutil
import subprocess
from typing import Optional

import cv2
import numpy as np

from .digit_model import SymbolClassifier
from .models import DetectedNoteAtom, MusicRow, PageExtraction, PageHeaderHints

KEY_RE = re.compile(r"((?:1|6)\s*=\s*[#♯b♭]?[A-Ga-g][#♯b♭]?)")
TIME_RE = re.compile(r"\b(\d{1,2})\s*/\s*(2|4|8|16)\b")
TEMPO_RE = re.compile(r"(?:BPM\s*[:=]?\s*|tempo\s*[:=]?\s*|=\s*)(\d{2,3})", re.IGNORECASE)


def _deskew_binary(bw_inv: np.ndarray) -> np.ndarray:
    """Estimates small scan tilt (within +/-5 degrees) using horizontal line projection variance."""
    h, w = bw_inv.shape
    if h < 120 or w < 120:
        return bw_inv

    # Downscale for fast angle search
    scale = min(1.0, 900.0 / max(h, w))
    small = cv2.resize(bw_inv, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_AREA)
    best_angle = 0.0
    best_score = -1.0

    cx, cy = small.shape[1] * 0.5, small.shape[0] * 0.5
    for angle in np.linspace(-4.0, 4.0, 33):
        mat = cv2.getRotationMatrix2D((cx, cy), float(angle), 1.0)
        rot = cv2.warpAffine(small, mat, (small.shape[1], small.shape[0]), flags=cv2.INTER_NEAREST)
        proj = rot.sum(axis=1).astype(np.float64)
        score = float(np.var(proj))
        if score > best_score:
            best_score = score
            best_angle = float(angle)

    if abs(best_angle) < 0.25:
        return bw_inv

    mat = cv2.getRotationMatrix2D((w * 0.5, h * 0.5), best_angle, 1.0)
    return cv2.warpAffine(bw_inv, mat, (w, h), flags=cv2.INTER_LINEAR, borderValue=0)


def _extract_header_via_tesseract(gray: np.ndarray, is_first_page: bool) -> PageHeaderHints:
    """Optional lightweight header OCR using system tesseract if available (e.g. Docker image)."""
    hints = PageHeaderHints()
    if not is_first_page or not shutil.which("tesseract"):
        return hints

    h, w = gray.shape
    crop = gray[: max(60, int(h * 0.20)), :]
    ok, png_buf = cv2.imencode(".png", crop)
    if not ok:
        return hints

    try:
        proc = subprocess.run(
            ["tesseract", "stdin", "stdout", "--psm", "6", "-l", "eng"],
            input=png_buf.tobytes(),
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            timeout=5,
            check=False,
        )
        text = proc.stdout.decode("utf-8", errors="ignore")
    except Exception:
        return hints

    km = KEY_RE.search(text)
    if km:
        hints.key = re.sub(r"\s+", "", km.group(1)).replace("♯", "#").replace("♭", "b")
    tm = TIME_RE.search(text)
    if tm:
        hints.time_sig = f"{tm.group(1)}/{tm.group(2)}"
    bm = TEMPO_RE.search(text)
    if bm:
        val = int(bm.group(1))
        if 40 <= val <= 240:
            hints.tempo = val
    return hints


def extract_raster_image(
    gray: np.ndarray,
    page_index: int,
    classifier: SymbolClassifier,
) -> PageExtraction:
    """
    Offline OpenCV + lightweight SymbolClassifier extractor for scanned / image-based Jianpu sheets.
    Handles single melody and two-hand piano Jianpu with lyrics/chord filtering.
    """
    if gray.ndim == 3:
        gray = cv2.cvtColor(gray, cv2.COLOR_BGR2GRAY)

    h, w = gray.shape
    # Upscale small web images so digits have enough pixels (~24-40px tall)
    if w < 1200:
        scale = min(2.4, 1600.0 / max(1, w))
        gray = cv2.resize(gray, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_CUBIC)
        h, w = gray.shape

    # Adaptive binarization that suppresses light gray watermarks / uneven paper
    blur = cv2.GaussianBlur(gray, (3, 3), 0)
    block_size = max(21, (min(h, w) // 40) | 1)
    bw_adapt = cv2.adaptiveThreshold(
        blur, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY_INV, block_size, 14
    )
    _, bw_otsu = cv2.threshold(blur, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)
    # Intersect to drop pale watermarks while keeping sharp dark ink
    bw = cv2.bitwise_and(bw_adapt, bw_otsu)
    bw = _deskew_binary(bw)
    _, bw = cv2.threshold(bw, 100, 255, cv2.THRESH_BINARY)

    header = _extract_header_via_tesseract(gray, page_index == 0)

    # Connected components pass 1: estimate median glyph height
    num_labels, labels, stats, centroids = cv2.connectedComponentsWithStats(bw, connectivity=8)

    candidate_heights: list[int] = []
    for idx in range(1, num_labels):
        cw = int(stats[idx, cv2.CC_STAT_WIDTH])
        ch = int(stats[idx, cv2.CC_STAT_HEIGHT])
        area = int(stats[idx, cv2.CC_STAT_AREA])
        if 12 <= ch <= max(90, int(h * 0.045)) and 4 <= cw <= ch * 1.15 and area >= 22:
            candidate_heights.append(ch)

    if len(candidate_heights) < 6:
        return PageExtraction(
            page_index=page_index,
            source_kind="raster",
            width=float(w),
            height=float(h),
            header=header,
            warnings=["此頁面未偵測到足夠的簡譜數字元件"],
        )

    candidate_heights.sort()
    median_h = float(candidate_heights[len(candidate_heights) // 2])
    median_h = max(14.0, min(72.0, median_h))

    # Extract horizontal lines (underlines + prolongation dashes) and vertical lines (barlines + braces)
    h_kernel_len = max(12, int(median_h * 0.52))
    h_kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (h_kernel_len, 1))
    h_mask = cv2.morphologyEx(bw, cv2.MORPH_OPEN, h_kernel)

    v_kernel_len = max(14, int(median_h * 0.92))
    v_kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (1, v_kernel_len))
    v_mask = cv2.morphologyEx(bw, cv2.MORPH_OPEN, v_kernel)

    # Extract line bounding boxes
    h_lines: list[tuple[float, float, float, float]] = []  # (x0, x1, yc, thickness)
    nh, _, hstats, hcent = cv2.connectedComponentsWithStats(h_mask, connectivity=8)
    for i in range(1, nh):
        lx, ly, lw, lh = (
            float(hstats[i, cv2.CC_STAT_LEFT]),
            float(hstats[i, cv2.CC_STAT_TOP]),
            float(hstats[i, cv2.CC_STAT_WIDTH]),
            float(hstats[i, cv2.CC_STAT_HEIGHT]),
        )
        if lh <= max(6.0, median_h * 0.30) and lw >= h_kernel_len:
            h_lines.append((lx, lx + lw, ly + lh * 0.5, lh))

    v_lines: list[tuple[float, float, float, float]] = []  # (xc, y0, y1, thickness)
    nv, _, vstats, _ = cv2.connectedComponentsWithStats(v_mask, connectivity=8)
    for i in range(1, nv):
        vx, vy, vw, vh = (
            float(vstats[i, cv2.CC_STAT_LEFT]),
            float(vstats[i, cv2.CC_STAT_TOP]),
            float(vstats[i, cv2.CC_STAT_WIDTH]),
            float(vstats[i, cv2.CC_STAT_HEIGHT]),
        )
        if vw <= max(8.0, median_h * 0.35) and vh >= v_kernel_len:
            v_lines.append((vx + vw * 0.5, vy, vy + vh, vw))

    # Build symbol-only binary image by subtracting long lines (preserving digit vertical strokes like '1'/'4'!)
    long_h_mask = cv2.morphologyEx(
        bw, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (max(18, int(median_h * 1.15)), 1))
    )
    tall_v_mask = cv2.morphologyEx(
        bw, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (1, max(20, int(median_h * 1.38))))
    )
    sym_bw = bw.copy()
    sym_bw[long_h_mask > 0] = 0
    sym_bw[tall_v_mask > 0] = 0

    n_sym, sym_labels, sstats, scent = cv2.connectedComponentsWithStats(sym_bw, connectivity=8)

    digit_cands: list[dict] = []
    acc_cands: list[dict] = []
    dots: list[tuple[float, float, float]] = []  # (xc, yc, area)
    arcs: list[tuple[float, float, float, float]] = []  # (x0, x1, y0, y1)

    top_cut = h * (0.14 if page_index == 0 else 0.06)
    bot_cut = h * 0.95

    for idx in range(1, n_sym):
        sx = int(sstats[idx, cv2.CC_STAT_LEFT])
        sy = int(sstats[idx, cv2.CC_STAT_TOP])
        sw = int(sstats[idx, cv2.CC_STAT_WIDTH])
        sh = int(sstats[idx, cv2.CC_STAT_HEIGHT])
        area = int(sstats[idx, cv2.CC_STAT_AREA])
        xc = float(scent[idx][0])
        yc = float(scent[idx][1])

        if yc < top_cut or yc > bot_cut:
            continue

        # Small circular dot (octave dot / rhythm dot / repeat dot)
        if (
            max(2, int(median_h * 0.09)) <= sw <= max(9, int(median_h * 0.36))
            and max(2, int(median_h * 0.09)) <= sh <= max(9, int(median_h * 0.36))
            and 0.45 <= (sw / max(1.0, float(sh))) <= 2.2
            and area >= 4
        ):
            dots.append((xc, yc, float(area)))
            continue

        # Curved slur/tie arc (wide, thin hollow arc)
        if sw >= median_h * 1.15 and 3 <= sh <= median_h * 0.85 and sw > sh * 2.2:
            fill_ratio = area / max(1.0, float(sw * sh))
            if fill_ratio < 0.42:
                arcs.append((float(sx), float(sx + sw), float(sy), float(sy + sh)))
                continue

        # Accidental candidate (smaller than digit, typically top-left of digit)
        if (
            median_h * 0.36 <= sh <= median_h * 0.82
            and median_h * 0.16 <= sw <= median_h * 0.72
            and area >= 12
        ):
            crop = (sym_labels[sy : sy + sh, sx : sx + sw] == idx).astype(np.uint8) * 255
            pred = classifier.predict(crop, allowed={"#", "b"})
            if pred.confidence >= 0.78:
                acc_cands.append({
                    "label": pred.label,
                    "conf": pred.confidence,
                    "x0": float(sx),
                    "y0": float(sy),
                    "x1": float(sx + sw),
                    "y1": float(sy + sh),
                    "xc": xc,
                    "yc": yc,
                })

        # Digit candidate (0..7)
        if (
            median_h * 0.62 <= sh <= median_h * 1.48
            and median_h * 0.14 <= sw <= median_h * 1.05
            and area >= max(16, int(median_h * 1.2))
        ):
            crop = (sym_labels[sy : sy + sh, sx : sx + sw] == idx).astype(np.uint8) * 255
            pred = classifier.predict(crop, allowed={"0", "1", "2", "3", "4", "5", "6", "7"})
            if pred.confidence >= 0.68:
                digit_cands.append({
                    "label": pred.label,
                    "conf": pred.confidence,
                    "x0": float(sx),
                    "y0": float(sy),
                    "x1": float(sx + sw),
                    "y1": float(sy + sh),
                    "xc": xc,
                    "yc": yc,
                    "w": float(sw),
                    "h": float(sh),
                })

    if len(digit_cands) < 4:
        return PageExtraction(
            page_index=page_index,
            source_kind="raster",
            width=float(w),
            height=float(h),
            header=header,
            warnings=["影像中辨識到的有效簡譜音符過少，建議使用較高解析度或乾淨原圖"],
        )

    # Cluster digit candidates into horizontal rows
    raw_rows: list[list[dict]] = []
    for dc in sorted(digit_cands, key=lambda c: (c["yc"], c["xc"])):
        placed = False
        for rr in raw_rows:
            ryc = sum(x["yc"] for x in rr) / len(rr)
            if abs(dc["yc"] - ryc) <= median_h * 0.72:
                rr.append(dc)
                placed = True
                break
        if not placed:
            raw_rows.append([dc])

    # Keep genuine music rows (drop lyric rows that accidentally matched a few digits)
    music_clusters: list[list[dict]] = []
    for rr in raw_rows:
        if len(rr) < 3:
            continue
        avg_conf = sum(x["conf"] for x in rr) / len(rr)
        ry0 = min(x["y0"] for x in rr)
        ry1 = max(x["y1"] for x in rr)
        # Count non-digit ink components in this row band (CJK lyric lines have many wide non-digit glyphs)
        non_digit_wide = 0
        for idx in range(1, n_sym):
            sy = int(sstats[idx, cv2.CC_STAT_TOP])
            sh = int(sstats[idx, cv2.CC_STAT_HEIGHT])
            sw = int(sstats[idx, cv2.CC_STAT_WIDTH])
            syc = sy + sh * 0.5
            if ry0 - 4 <= syc <= ry1 + 4 and sw >= median_h * 0.78 and sh >= median_h * 0.65:
                non_digit_wide += 1
        # Check if barlines intersect this row
        bar_hits = sum(
            1 for vx, vy0, vy1, _ in v_lines
            if min(vy1, ry1 + median_h * 0.5) - max(vy0, ry0 - median_h * 0.5) >= median_h * 0.8
        )
        if avg_conf < 0.74 and bar_hits == 0:
            continue
        if non_digit_wide > len(rr) * 1.4 and bar_hits == 0:
            continue
        music_clusters.append(rr)

    if not music_clusters:
        return PageExtraction(
            page_index=page_index,
            source_kind="raster",
            width=float(w),
            height=float(h),
            header=header,
            warnings=["未能從影像中分離出有效簡譜樂行"],
        )

    music_clusters.sort(key=lambda cl: sum(x["yc"] for x in cl) / len(cl))

    # Merge vertically stacked chord sub-rows inside the same staff
    merged_clusters: list[list[dict]] = []
    for cl in music_clusters:
        if merged_clusters:
            prev = merged_clusters[-1]
            prev_yc = sum(x["yc"] for x in prev) / len(prev)
            cur_yc = sum(x["yc"] for x in cl) / len(cl)
            if 0 < cur_yc - prev_yc <= median_h * 1.55:
                aligned = sum(
                    1 for c in cl if any(abs(c["xc"] - p["xc"]) <= median_h * 0.65 for p in prev)
                )
                if aligned >= max(2, int(len(cl) * 0.6)) and len(cl) <= len(prev):
                    prev.extend(cl)
                    continue
        merged_clusters.append(cl)

    rows: list[MusicRow] = []
    low_conf_count = 0

    for cl in merged_clusters:
        y_top = min(c["y0"] for c in cl)
        y_bot = max(c["y1"] for c in cl)
        y_center = sum(c["yc"] for c in cl) / len(cl)
        x_left = min(c["x0"] for c in cl)
        x_right = max(c["x1"] for c in cl)
        row_h = max(median_h, y_bot - y_top)

        cl_sorted = sorted(cl, key=lambda c: (c["xc"], c["yc"]))
        columns: list[list[dict]] = []
        for d in cl_sorted:
            if columns and abs(d["xc"] - columns[-1][0]["xc"]) <= median_h * 0.55:
                columns[-1].append(d)
            else:
                columns.append([d])

        atoms: list[DetectedNoteAtom] = []

        for col in columns:
            col.sort(key=lambda c: c["yc"])
            cx = sum(c["xc"] for c in col) / len(col)
            top_y = min(c["y0"] for c in col)
            bot_y = max(c["y1"] for c in col)
            col_w = max(c["x1"] for c in col) - min(c["x0"] for c in col)
            min_conf = min(c["conf"] for c in col)
            if min_conf < 0.78:
                low_conf_count += 1

            # Underlines below bot_y
            under_ys: list[float] = []
            for lx0, lx1, ly, _ in h_lines:
                if (bot_y - 2.0) <= ly <= (bot_y + median_h * 1.15) and (lx0 - 3.0) <= cx <= (lx1 + 3.0):
                    if all(abs(ly - uy) > max(2.5, median_h * 0.14) for uy in under_ys):
                        under_ys.append(ly)
            underlines = min(3, len(under_ys))
            under_bot = max(under_ys) if under_ys else bot_y

            # Octave dots above and below
            above_dots = [
                dy for dx, dy, _ in dots
                if abs(dx - cx) <= median_h * 0.55 and (top_y - median_h * 1.35) <= dy <= (top_y + 1.0)
            ]
            below_dots = [
                dy for dx, dy, _ in dots
                if abs(dx - cx) <= median_h * 0.55 and (under_bot + 1.0) <= dy <= (under_bot + median_h * 1.45)
            ]

            def _dedup_y(ys: list[float]) -> int:
                ys_s = sorted(ys)
                kept: list[float] = []
                for yv in ys_s:
                    if not kept or yv - kept[-1] > max(2.5, median_h * 0.16):
                        kept.append(yv)
                return min(2, len(kept))

            oct_offset = _dedup_y(above_dots) - _dedup_y(below_dots)

            # Rhythm dots to the right of digit at midline
            r_dots = [
                dx for dx, dy, _ in dots
                if (max(c["x1"] for c in col) + 1.0) <= dx <= (max(c["x1"] for c in col) + median_h * 0.95)
                and (top_y + row_h * 0.18) <= dy <= (bot_y + 2.0)
            ]
            rhythm_dots = min(2, len({round(dx / max(3.0, median_h * 0.2)) for dx in r_dots}))

            # Attach accidentals
            pitches: list[tuple[int, str, int]] = []
            for d in col:
                deg = int(d["label"])
                acc = ""
                for ac in acc_cands:
                    if (d["x0"] - median_h * 1.15) <= ac["xc"] <= (d["x0"] + 2.0):
                        if (d["y0"] - median_h * 0.55) <= ac["yc"] <= (d["y1"] + median_h * 0.2):
                            acc = ac["label"]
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
                    dots=rhythm_dots,
                    confidence=min_conf,
                ))
            else:
                valid = [p for p in pitches if p[0] > 0]
                if not valid:
                    continue
                atoms.append(DetectedNoteAtom(
                    kind="note",
                    x=cx,
                    y=y_center,
                    w=col_w,
                    h=bot_y - top_y,
                    degree=valid[0][0],
                    accidental=valid[0][1],
                    octave_offset=valid[0][2],
                    underlines=underlines,
                    dots=rhythm_dots,
                    chord_degrees=valid if len(valid) > 1 else [],
                    confidence=min_conf,
                ))

        # Prolongation dashes (midline short horizontal bars)
        for lx0, lx1, ly, _ in h_lines:
            lw = lx1 - lx0
            if (y_top + row_h * 0.18) <= ly <= (y_bot - row_h * 0.15) and (median_h * 0.32) <= lw <= (median_h * 1.9):
                mid_x = (lx0 + lx1) * 0.5
                if not any(abs(a.x - mid_x) < median_h * 0.45 for a in atoms):
                    atoms.append(DetectedNoteAtom(kind="dash", x=mid_x, y=ly, w=lw, h=2.0))

        # Barlines (vertical segments spanning row)
        bar_xs: list[float] = []
        for vx, vy0, vy1, _ in v_lines:
            overlap = min(vy1, y_bot + median_h * 0.45) - max(vy0, y_top - median_h * 0.45)
            if overlap >= median_h * 0.80 and (x_left - median_h * 2.8) <= vx <= (x_right + median_h * 2.8):
                # Avoid mistaking a narrow '1' digit for a barline
                if any(a.kind == "note" and abs(a.x - vx) <= median_h * 0.35 for a in atoms):
                    continue
                bar_xs.append(vx)

        bar_xs.sort()
        bar_groups: list[list[float]] = []
        for bx in bar_xs:
            if bar_groups and bx - bar_groups[-1][-1] <= median_h * 0.60:
                bar_groups[-1].append(bx)
            else:
                bar_groups.append([bx])

        for bg in bar_groups:
            gx = sum(bg) / len(bg)
            l_dots = [dy for dx, dy, _ in dots if (gx - median_h * 0.95) <= dx < (gx - 2.0) and y_top <= dy <= y_bot]
            r_dots = [dy for dx, dy, _ in dots if (gx + 2.0) < dx <= (gx + median_h * 0.95) and y_top <= dy <= y_bot]
            has_l, has_r = len(l_dots) >= 2, len(r_dots) >= 2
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

        # Ties from curved arcs above the row
        note_atoms = [a for a in atoms if a.kind == "note"]
        for ax0, ax1, ay0, ay1 in arcs:
            if (y_top - median_h * 1.9) <= ay1 <= (y_top + median_h * 0.5):
                sn = min(note_atoms, key=lambda a: abs(a.x - ax0), default=None)
                en = min(note_atoms, key=lambda a: abs(a.x - ax1), default=None)
                if (
                    sn is not None
                    and en is not None
                    and sn is not en
                    and abs(sn.x - ax0) <= median_h * 1.2
                    and abs(en.x - ax1) <= median_h * 1.2
                    and sn.degree == en.degree
                    and sn.octave_offset == en.octave_offset
                ):
                    sn.tie_out = True

        rows.append(MusicRow(
            y_center=y_center,
            y_top=y_top,
            y_bottom=y_bot,
            x_left=x_left,
            x_right=x_right,
            atoms=atoms,
        ))

    # Pair two-hand piano rows via left connector lines or tight aligned barlines
    _pair_raster_two_hand_rows(rows, v_lines, median_h)

    warnings: list[str] = []
    if low_conf_count >= 5:
        warnings.append(f"第 {page_index + 1} 頁有 {low_conf_count} 個音符辨識信心度偏低，建議開啟快速校正對照原譜微調")

    return PageExtraction(
        page_index=page_index,
        source_kind="raster",
        width=float(w),
        height=float(h),
        header=header,
        rows=rows,
        warnings=warnings,
    )


def _pair_raster_two_hand_rows(
    rows: list[MusicRow],
    v_lines: list[tuple[float, float, float, float]],
    median_h: float,
) -> None:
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
        has_connector = any(
            (left_x - median_h * 3.8) <= vx <= (left_x + median_h * 0.9)
            and vy0 <= (r1.y_center + median_h * 0.6)
            and vy1 >= (r2.y_center - median_h * 0.6)
            for vx, vy0, vy1, _ in v_lines
        )
        b1 = [a.x for a in r1.atoms if a.kind in {"barline", "double_bar", "repeat_start", "repeat_end", "repeat_both"}]
        b2 = [a.x for a in r2.atoms if a.kind in {"barline", "double_bar", "repeat_start", "repeat_end", "repeat_both"}]
        matched = sum(1 for x1 in b1 if any(abs(x1 - x2) <= median_h * 1.1 for x2 in b2)) if (len(b1) >= 2 and len(b2) >= 2) else 0
        next_gap = (rows[i + 2].y_top - r2.y_bottom) if i + 2 < len(rows) else gap * 1.6
        if has_connector or (matched >= 2 and gap < next_gap * 0.82):
            r1.hand = "rh"
            r2.hand = "lh"
            r1.system_group = sys_id
            r2.system_group = sys_id
            used.add(i)
            used.add(i + 1)
            sys_id += 1
