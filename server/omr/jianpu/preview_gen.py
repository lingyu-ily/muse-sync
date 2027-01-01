from __future__ import annotations

import os
from typing import Any

import cv2
import numpy as np
import pymupdf as fitz


def _encode_bounded_jpeg(bgr_or_gray: np.ndarray, max_width: int, quality: int) -> bytes:
    h, w = bgr_or_gray.shape[:2]
    img = bgr_or_gray
    if w > max_width:
        scale = max_width / float(w)
        img = cv2.resize(img, (max_width, max(1, int(round(h * scale)))), interpolation=cv2.INTER_AREA)
    ok, buf = cv2.imencode(".jpg", img, [int(cv2.IMWRITE_JPEG_QUALITY), int(quality)])
    return buf.tobytes() if ok else b""


def generate_previews(
    input_path: str,
    is_pdf: bool,
    preview_dir: str,
    max_pages: int,
    max_total_bytes: int,
) -> list[dict[str, Any]]:
    """
    Generates compressed JPEG preview pages strictly bounded under max_total_bytes
    for side-by-side proofreading in JianpuCorrectionModal.
    """
    os.makedirs(preview_dir, exist_ok=True)
    raw_images: list[np.ndarray] = []

    if is_pdf:
        doc = fitz.open(input_path)
        try:
            count = min(len(doc), max(1, max_pages))
            for i in range(count):
                pix = doc[i].get_pixmap(dpi=130, colorspace=fitz.csRGB)
                arr = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width, 3)
                raw_images.append(cv2.cvtColor(arr, cv2.COLOR_RGB2BGR))
        finally:
            doc.close()
    else:
        img = cv2.imread(input_path, cv2.IMREAD_COLOR)
        if img is not None:
            raw_images.append(img)

    if not raw_images:
        return []

    # Try descending (max_width, jpeg_quality) presets until total size fits under max_total_bytes
    presets = [
        (1100, 76),
        (960, 68),
        (820, 58),
        (700, 48),
        (560, 40),
    ]

    chosen_buffers: list[bytes] = []
    for max_w, q in presets:
        buffers = [_encode_bounded_jpeg(img, max_w, q) for img in raw_images]
        total = sum(len(b) for b in buffers)
        chosen_buffers = buffers
        if total <= max_total_bytes:
            break

    # If still over budget (many pages), include as many leading pages as fit
    results: list[dict[str, Any]] = []
    used = 0
    for idx, data in enumerate(chosen_buffers):
        if not data:
            continue
        if used + len(data) > max_total_bytes and results:
            break
        out_path = os.path.join(preview_dir, f"page-{idx}.jpg")
        with open(out_path, "wb") as f:
            f.write(data)
        used += len(data)
        results.append({
            "page": idx,
            "path": out_path,
            "mimeType": "image/jpeg",
            "bytes": len(data),
        })

    return results
