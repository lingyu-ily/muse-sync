from __future__ import annotations

from dataclasses import dataclass
from typing import Optional

import cv2
import numpy as np
import pymupdf as fitz

# Classes recognized by the isolated Jianpu symbol classifier
TARGET_CLASSES = ("0", "1", "2", "3", "4", "5", "6", "7", "#", "b")
BASE14_FONTS = ("helv", "hebo", "tiro", "tibo", "cour", "cobo")


@dataclass
class SymbolPrediction:
    label: str
    confidence: float
    second_best: float


def _normalize_glyph(binary_crop: np.ndarray, size: int = 24) -> np.ndarray:
    """Centers and aspect-preserving resizes a binary foreground (255) glyph onto a size x size canvas."""
    ys, xs = np.where(binary_crop > 0)
    if len(ys) == 0:
        return np.zeros((size, size), dtype=np.uint8)

    y0, y1 = int(ys.min()), int(ys.max()) + 1
    x0, x1 = int(xs.min()), int(xs.max()) + 1
    tight = binary_crop[y0:y1, x0:x1]
    th, tw = tight.shape

    inner = size - 4
    scale = min(inner / max(1, tw), inner / max(1, th))
    nw = max(1, min(inner, int(round(tw * scale))))
    nh = max(1, min(inner, int(round(th * scale))))
    resized = cv2.resize(tight, (nw, nh), interpolation=cv2.INTER_AREA if scale < 1 else cv2.INTER_LINEAR)
    _, resized = cv2.threshold(resized, 96, 255, cv2.THRESH_BINARY)

    canvas = np.zeros((size, size), dtype=np.uint8)
    ox = (size - nw) // 2
    oy = (size - nh) // 2
    canvas[oy : oy + nh, ox : ox + nw] = resized
    return canvas


def _extract_feature_vector(norm: np.ndarray, orig_aspect: float) -> np.ndarray:
    """
    Combines:
      1. Soft Gaussian-blurred ink density (24x24 -> 12x12 = 144 dims)
      2. 3x3 spatial 4-bin Sobel gradient orientation histogram (36 dims)
      3. Horizontal & vertical ink projection profiles (24 dims)
      4. Compact aspect ratio hint (2 dims)
    """
    f_img = norm.astype(np.float32) / 255.0
    blurred = cv2.GaussianBlur(f_img, (3, 3), 0.7)
    down = cv2.resize(blurred, (12, 12), interpolation=cv2.INTER_AREA).reshape(-1)

    gx = cv2.Sobel(blurred, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(blurred, cv2.CV_32F, 0, 1, ksize=3)
    mag = np.sqrt(gx * gx + gy * gy)
    ang = (np.arctan2(gy, gx) % np.pi)  # unsigned [0, pi)

    hog_bins: list[float] = []
    step = norm.shape[0] // 3
    for ry in range(3):
        for rx in range(3):
            m_cell = mag[ry * step : (ry + 1) * step, rx * step : (rx + 1) * step]
            a_cell = ang[ry * step : (ry + 1) * step, rx * step : (rx + 1) * step]
            hist, _ = np.histogram(a_cell, bins=4, range=(0.0, np.pi), weights=m_cell)
            hog_bins.extend(hist.tolist())
    hog = np.array(hog_bins, dtype=np.float32)
    hog_norm = float(np.linalg.norm(hog))
    if hog_norm > 1e-6:
        hog /= hog_norm

    proj_x = cv2.resize(f_img.mean(axis=0, keepdims=True), (12, 1), interpolation=cv2.INTER_AREA).reshape(-1)
    proj_y = cv2.resize(f_img.mean(axis=1, keepdims=True), (1, 12), interpolation=cv2.INTER_AREA).reshape(-1)

    aspect_clamped = float(np.clip(orig_aspect, 0.15, 1.5))
    meta = np.array([aspect_clamped * 0.4, (1.0 / max(0.2, aspect_clamped)) * 0.2], dtype=np.float32)

    vec = np.concatenate([down * 1.4, hog * 1.2, proj_x * 0.7, proj_y * 0.7, meta])
    nrm = float(np.linalg.norm(vec))
    return vec / nrm if nrm > 1e-6 else vec


def _count_holes(binary_crop: np.ndarray) -> tuple[int, list[float]]:
    """Returns (hole_count, relative_y_centers_of_holes) for topological disambiguation (0, 4, 6, b)."""
    padded = cv2.copyMakeBorder(binary_crop, 2, 2, 2, 2, cv2.BORDER_CONSTANT, value=0)
    contours, hierarchy = cv2.findContours(padded, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_SIMPLE)
    if hierarchy is None:
        return 0, []
    h_img = max(1, padded.shape[0] - 4)
    total_area = max(1.0, float(binary_crop.shape[0] * binary_crop.shape[1]))
    hole_ys: list[float] = []
    for idx, cnt in enumerate(contours):
        parent = hierarchy[0][idx][3]
        if parent != -1:
            area = cv2.contourArea(cnt)
            if area >= max(4.0, total_area * 0.025):
                m = cv2.moments(cnt)
                if m["m00"] > 0:
                    cy = (m["m01"] / m["m00"] - 2.0) / h_img
                    hole_ys.append(float(np.clip(cy, 0.0, 1.0)))
    return len(hole_ys), hole_ys


class SymbolClassifier:
    """
    Fast, zero-weight-file offline classifier for isolated Jianpu glyphs (0-7, #, b).
    Synthesizes multi-font prototypes from PyMuPDF built-in Base-14 Serif/Sans/Bold/Mono fonts
    + stroke thickness variations in ~30ms on first instantiation.
    """

    def __init__(self) -> None:
        self._labels: list[str] = []
        self._proto_matrix: Optional[np.ndarray] = None
        self._build_prototypes()

    def _render_fitz_glyph(self, ch: str, fontname: str) -> Optional[np.ndarray]:
        doc = fitz.open()
        try:
            page = doc.new_page(width=64, height=64)
            page.insert_text((14, 48), ch, fontsize=40, fontname=fontname, color=(0, 0, 0))
            pix = page.get_pixmap(dpi=144, colorspace=fitz.csGRAY)
            img = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width)
            _, bw = cv2.threshold(img, 200, 255, cv2.THRESH_BINARY_INV)
            ys, xs = np.where(bw > 0)
            if len(ys) == 0:
                return None
            return bw[ys.min() : ys.max() + 1, xs.min() : xs.max() + 1]
        finally:
            doc.close()

    def _build_prototypes(self) -> None:
        vecs: list[np.ndarray] = []
        labels: list[str] = []

        k2 = np.ones((2, 2), dtype=np.uint8)
        k3 = np.ones((3, 3), dtype=np.uint8)

        for ch in TARGET_CLASSES:
            for font in BASE14_FONTS:
                crop = self._render_fitz_glyph(ch, font)
                if crop is None:
                    continue
                ch_h, ch_w = crop.shape
                aspect = ch_w / max(1.0, float(ch_h))

                # Normal + slightly dilated (bold/scanned ink bleed) + slightly eroded (thin font)
                variants = [
                    crop,
                    cv2.dilate(crop, k2, iterations=1),
                    cv2.erode(crop, k2, iterations=1),
                ]
                if ch == "1":
                    # Add bare vertical stroke prototype (sans-serif '1' without serif/hook)
                    bar = np.zeros((32, 10), dtype=np.uint8)
                    bar[2:30, 3:7] = 255
                    variants.append(bar)
                elif ch == "#":
                    variants.append(cv2.dilate(crop, k3, iterations=1))

                for v in variants:
                    if np.count_nonzero(v) < 6:
                        continue
                    norm = _normalize_glyph(v, 24)
                    vecs.append(_extract_feature_vector(norm, aspect))
                    labels.append(ch)

        self._labels = labels
        self._proto_matrix = np.vstack(vecs).astype(np.float32)

    def predict(
        self,
        binary_crop: np.ndarray,
        allowed: Optional[set[str]] = None,
    ) -> SymbolPrediction:
        if self._proto_matrix is None or binary_crop.size == 0:
            return SymbolPrediction(label="?", confidence=0.0, second_best=0.0)

        h, w = binary_crop.shape
        aspect = w / max(1.0, float(h))
        norm = _normalize_glyph(binary_crop, 24)
        feat = _extract_feature_vector(norm, aspect)

        sims = self._proto_matrix @ feat  # cosine similarity per prototype

        # Aggregate max similarity per class
        class_scores: dict[str, float] = {}
        for idx, lbl in enumerate(self._labels):
            if allowed is not None and lbl not in allowed:
                continue
            sc = float(sims[idx])
            if lbl not in class_scores or sc > class_scores[lbl]:
                class_scores[lbl] = sc

        if not class_scores:
            return SymbolPrediction(label="?", confidence=0.0, second_best=0.0)

        # Lightweight topological bonuses/penalties for reliable disambiguation
        holes, hole_ys = _count_holes(binary_crop)
        if holes == 1:
            cy = hole_ys[0]
            if 0.35 <= cy <= 0.65 and "0" in class_scores:
                class_scores["0"] += 0.06
            if cy >= 0.50:
                if "6" in class_scores:
                    class_scores["6"] += 0.05
                if "b" in class_scores:
                    class_scores["b"] += 0.04
            if 0.25 <= cy <= 0.68 and "4" in class_scores:
                class_scores["4"] += 0.03
        elif holes == 0:
            if "0" in class_scores:
                class_scores["0"] -= 0.08
            if "6" in class_scores:
                class_scores["6"] -= 0.04

        if aspect < 0.38 and "1" in class_scores:
            class_scores["1"] += 0.07

        ranked = sorted(class_scores.items(), key=lambda kv: kv[1], reverse=True)
        best_lbl, best_sc = ranked[0]
        second_sc = ranked[1][1] if len(ranked) > 1 else 0.0
        return SymbolPrediction(
            label=best_lbl,
            confidence=max(0.0, min(1.0, best_sc)),
            second_best=max(0.0, min(1.0, second_sc)),
        )
