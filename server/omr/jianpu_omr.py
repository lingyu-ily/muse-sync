#!/usr/bin/env python3
"""
Muse-Sync offline Jianpu OMR CLI worker.

Modes:
  --mode check
      Verifies fitz (PyMuPDF), cv2 (OpenCV), and numpy are importable.
  --mode classify --input <file.pdf>
      Fast PDF pre-classifier returning JSON on stdout: { detectedMode: "staff" | "jianpu", ... }.
  --mode recognize --input <file.pdf|image> --output-json <out.json> [--preview-dir <dir>]
      Extracts Jianpu Text IR from vector PDF, raster PDF, or image file + compressed previews.
"""
from __future__ import annotations

import argparse
import json
import os
import sys


def _log_progress(msg: str) -> None:
    sys.stderr.write(f"[JIANPU_OMR] {msg}\n")
    sys.stderr.flush()


def cmd_check() -> int:
    try:
        import cv2  # noqa: F401
        import numpy  # noqa: F401
        import pymupdf  # noqa: F401
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False))
        return 1
    print(json.dumps({"ok": True, "engine": "Python Jianpu OMR (PyMuPDF + OpenCV)"}, ensure_ascii=False))
    return 0


def cmd_classify(input_path: str) -> int:
    from jianpu.classifier import classify_pdf

    result = classify_pdf(input_path)
    print(json.dumps(result, ensure_ascii=False))
    return 0


def cmd_recognize(
    input_path: str,
    output_json: str,
    title: str,
    preview_dir: str | None,
    max_pages: int,
    max_preview_bytes: int,
) -> int:
    import cv2
    import numpy as np
    import pymupdf as fitz

    from jianpu.digit_model import SymbolClassifier
    from jianpu.layout_builder import build_jianpu_ir
    from jianpu.models import PageExtraction
    from jianpu.preview_gen import generate_previews
    from jianpu.raster_extractor import extract_raster_image
    from jianpu.vector_extractor import extract_vector_page

    ext = os.path.splitext(input_path)[1].lower()
    is_pdf = ext == ".pdf"

    pages: list[PageExtraction] = []
    classifier: SymbolClassifier | None = None

    if is_pdf:
        _log_progress("LOAD 正在載入 PDF 簡譜頁面...")
        doc = fitz.open(input_path)
        try:
            page_count = min(len(doc), max(1, max_pages))
            for idx in range(page_count):
                _log_progress(f"PAGE 正在解析第 {idx + 1} / {page_count} 頁...")
                page = doc[idx]
                extracted = extract_vector_page(page, idx)
                if extracted is None:
                    _log_progress(f"RASTER 第 {idx + 1} 頁為圖片型簡譜，執行影像符號辨識...")
                    if classifier is None:
                        classifier = SymbolClassifier()
                    pix = page.get_pixmap(dpi=260, colorspace=fitz.csGRAY)
                    gray = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width)
                    extracted = extract_raster_image(gray, idx, classifier)
                pages.append(extracted)
        finally:
            doc.close()
    else:
        _log_progress("RASTER 正在分析簡譜圖片與版面結構...")
        gray = cv2.imread(input_path, cv2.IMREAD_GRAYSCALE)
        if gray is None:
            raise RuntimeError("無法讀取上傳的圖片檔案（格式損毀或不支援）")
        classifier = SymbolClassifier()
        pages.append(extract_raster_image(gray, 0, classifier))

    _log_progress("BUILD 正在組裝簡譜小節與左右手聲部...")
    ir_result = build_jianpu_ir(pages, fallback_title=title)

    total_rows = sum(len(p.rows) for p in pages)
    if total_rows == 0:
        raise RuntimeError("未能從檔案中辨識出有效簡譜（請確認為清晰簡譜 PDF/圖片，或改用純文字簡譜匯入）")

    preview_files: list[dict] = []
    if preview_dir:
        _log_progress("PREVIEW 正在產生原譜壓縮預覽圖...")
        preview_files = generate_previews(
            input_path=input_path,
            is_pdf=is_pdf,
            preview_dir=preview_dir,
            max_pages=max_pages,
            max_total_bytes=max_preview_bytes,
        )

    ir_result["previewFiles"] = preview_files
    ir_result["sourceKinds"] = [p.source_kind for p in pages]

    with open(output_json, "w", encoding="utf-8") as f:
        json.dump(ir_result, f, ensure_ascii=False, indent=2)

    _log_progress("EXPORT 簡譜辨識完成")
    return 0


def main() -> int:
    # Ensure sibling jianpu package is importable regardless of cwd
    script_dir = os.path.dirname(os.path.abspath(__file__))
    if script_dir not in sys.path:
        sys.path.insert(0, script_dir)

    parser = argparse.ArgumentParser(description="Muse-Sync offline Jianpu OMR worker")
    parser.add_argument("--mode", choices=["check", "classify", "recognize"], required=True)
    parser.add_argument("--input", default="")
    parser.add_argument("--output-json", default="")
    parser.add_argument("--title", default="未命名簡譜")
    parser.add_argument("--preview-dir", default="")
    parser.add_argument("--max-pages", type=int, default=20)
    parser.add_argument("--max-preview-bytes", type=int, default=2 * 1024 * 1024)
    args = parser.parse_args()

    try:
        if args.mode == "check":
            return cmd_check()
        if args.mode == "classify":
            if not args.input:
                raise ValueError("--input is required for classify mode")
            return cmd_classify(args.input)
        if not args.input or not args.output_json:
            raise ValueError("--input and --output-json are required for recognize mode")
        return cmd_recognize(
            input_path=args.input,
            output_json=args.output_json,
            title=args.title,
            preview_dir=args.preview_dir or None,
            max_pages=args.max_pages,
            max_preview_bytes=args.max_preview_bytes,
        )
    except Exception as exc:
        sys.stderr.write(f"ERROR: {exc}\n")
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
