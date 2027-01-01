from __future__ import annotations

import re
from typing import Any

import cv2
import numpy as np
import pymupdf as fitz

KEY_HEADER_RE = re.compile(r"(?:1|6)\s*=\s*[#♯b♭]?[A-Ga-g][#♯b♭]?")


def _count_staff_groups_in_gray(gray: np.ndarray) -> int:
    """Detects 5-line Western musical staff groups via horizontal morphology & equal-spacing clustering."""
    h, w = gray.shape
    if h < 100 or w < 100:
        return 0

    # Invert binary so dark ink = 255
    _, bw = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)

    # Extract long horizontal lines (>= 28% of page width)
    min_line_len = max(40, int(w * 0.28))
    kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (min_line_len, 1))
    horiz = cv2.morphologyEx(bw, cv2.MORPH_OPEN, kernel)

    row_sums = horiz.sum(axis=1) / 255.0
    active_rows = np.where(row_sums >= min_line_len * 0.85)[0]
    if len(active_rows) < 5:
        return 0

    # Collapse adjacent active pixel rows into distinct line y-centers
    lines: list[float] = []
    start = int(active_rows[0])
    prev = start
    for r in active_rows[1:]:
        ri = int(r)
        if ri <= prev + 2:
            prev = ri
        else:
            lines.append((start + prev) * 0.5)
            start = ri
            prev = ri
    lines.append((start + prev) * 0.5)

    if len(lines) < 5:
        return 0

    # Count 5-line groups with consistent inter-line spacing (typically 4..30 px at 130 DPI)
    staff_groups = 0
    i = 0
    while i + 4 < len(lines):
        diffs = [lines[i + k + 1] - lines[i + k] for k in range(4)]
        avg_d = sum(diffs) / 4.0
        if 3.5 <= avg_d <= 35.0 and all(abs(d - avg_d) <= max(2.2, avg_d * 0.28) for d in diffs):
            staff_groups += 1
            i += 5
        else:
            i += 1

    return staff_groups


def _score_vector_jianpu_hints(page: fitz.Page) -> tuple[float, list[str]]:
    """Scores vector text clues indicating Jianpu notation."""
    text = page.get_text("text") or ""
    if not text.strip():
        return 0.0, []

    score = 0.0
    reasons: list[str] = []

    if KEY_HEADER_RE.search(text):
        score += 3.0
        reasons.append("偵測到簡譜調號標記 (1=X)")

    # Count isolated music digits 0-7 separated by spaces / barlines
    digits = re.findall(r"(?:^|[\s|])[#b]?[0-7](?=[\s|.,'_\-]|$)", text)
    if len(digits) >= 16:
        score += 3.0
        reasons.append(f"偵測到高密度簡譜數字 ({len(digits)})")
    elif len(digits) >= 6:
        score += 1.2

    barlines = text.count("|")
    if barlines >= 4:
        score += 1.5
        reasons.append("偵測到向量小節線")

    return score, reasons


def classify_pdf(pdf_path: str) -> dict[str, Any]:
    """
    Fast pre-classifier deciding whether a PDF should route to Western staff OMR (Audiveris)
    or Jianpu OMR (Python). Inspects up to the first 2 pages.
    """
    doc = fitz.open(pdf_path)
    try:
        sample_pages = min(2, len(doc))
        total_staff_groups = 0
        total_jianpu_score = 0.0
        reasons: list[str] = []

        for idx in range(sample_pages):
            page = doc[idx]
            vec_score, vec_reasons = _score_vector_jianpu_hints(page)
            total_jianpu_score += vec_score
            reasons.extend(vec_reasons)

            pix = page.get_pixmap(dpi=130, colorspace=fitz.csGRAY)
            img = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width)
            staffs = _count_staff_groups_in_gray(img)
            total_staff_groups += staffs

            # If vector text is absent, check for raster Jianpu clues (absence of staves + digit-sized CC rows)
            if vec_score == 0.0 and staffs == 0:
                total_jianpu_score += 1.5

        if total_staff_groups >= 2 and total_jianpu_score < 4.5:
            return {
                "detectedMode": "staff",
                "confidence": min(0.98, 0.75 + total_staff_groups * 0.04),
                "staffGroups": total_staff_groups,
                "reason": f"偵測到 {total_staff_groups} 組五線譜線群",
            }

        if total_staff_groups >= 2 and total_jianpu_score >= 4.5:
            # Hybrid staff + jianpu sheet: default to staff unless user selects jianpu manually
            return {
                "detectedMode": "staff",
                "confidence": 0.62,
                "staffGroups": total_staff_groups,
                "reason": "偵測到五線譜與簡譜混合排版，預設走五線譜辨識（可手動切換簡譜）",
            }

        return {
            "detectedMode": "jianpu",
            "confidence": min(0.96, 0.70 + total_jianpu_score * 0.05),
            "staffGroups": total_staff_groups,
            "reason": "、".join(dict.fromkeys(reasons)) if reasons else "未偵測到五線譜線群，判定為簡譜",
        }
    finally:
        doc.close()
