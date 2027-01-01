from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest

import cv2
import numpy as np
import pymupdf as fitz

OMR_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
WORKER_SCRIPT = os.path.join(OMR_DIR, "jianpu_omr.py")


def _make_vector_single_melody_pdf(path: str) -> None:
    doc = fitz.open()
    page = doc.new_page(width=595, height=842)
    # Header
    page.insert_text((230, 62), "Starlight Test", fontsize=20, fontname="hebo")
    page.insert_text((60, 96), "1=G   4/4   BPM=84", fontsize=12, fontname="helv")

    # Chord symbols above row (should be ignored)
    page.insert_text((76, 150), "G          Em          C          D", fontsize=11, fontname="helv")

    # Row 1: | 1 2 3 5_ 6_ | 5 - - 0 |
    y = 182
    x_positions = [
        (60, "|"),
        (82, "1"),
        (124, "2"),
        (166, "3"),
        (208, "5"),
        (242, "6"),
        (276, "|"),
        (300, "5"),
        (342, "-"),
        (384, "-"),
        (426, "0"),
        (466, "|"),
    ]
    for x, ch in x_positions:
        page.insert_text((x, y), ch, fontsize=16, fontname="helv")

    # Single underline under 5 (x=208) and 6 (x=242)
    page.draw_line((204, y + 5), (254, y + 5), color=(0, 0, 0), width=1.2)
    # High octave dot above 1 (x=82)
    page.draw_circle((86, y - 18), 1.6, color=(0, 0, 0), fill=(0, 0, 0))

    # Lyrics below row (should be ignored)
    page.insert_text((80, 212), "Star light shines bright through the night", fontsize=11, fontname="helv")

    doc.save(path)
    doc.close()


def _make_vector_two_hand_pdf(path: str) -> None:
    doc = fitz.open()
    page = doc.new_page(width=595, height=842)
    page.insert_text((220, 58), "Two Hand Etude", fontsize=18, fontname="hebo")
    page.insert_text((60, 92), "1=C   4/4   BPM=96", fontsize=12, fontname="helv")

    rh_y = 175
    lh_y = 225
    # Left brace / vertical connector spanning both hands
    page.draw_line((52, rh_y - 14), (52, lh_y + 4), color=(0, 0, 0), width=1.8)

    rh_tokens = [(60, "|"), (85, "3"), (125, "5"), (165, "6"), (205, "5"), (245, "|"), (270, "2"), (310, "1"), (350, "2"), (390, "-"), (430, "|")]
    lh_tokens = [(60, "|"), (85, "1"), (125, "5"), (165, "1"), (205, "5"), (245, "|"), (270, "5"), (310, "2"), (350, "5"), (390, "2"), (430, "|")]

    for x, ch in rh_tokens:
        page.insert_text((x, rh_y), ch, fontsize=15, fontname="helv")
    for x, ch in lh_tokens:
        page.insert_text((x, lh_y), ch, fontsize=15, fontname="helv")
        if ch in "125":
            # Low octave dot under left hand notes
            page.draw_circle((x + 4, lh_y + 6), 1.5, color=(0, 0, 0), fill=(0, 0, 0))

    doc.save(path)
    doc.close()


def _make_western_staff_pdf(path: str) -> None:
    doc = fitz.open()
    page = doc.new_page(width=595, height=842)
    # Draw 4 standard 5-line staves
    for s in range(4):
        base_y = 120 + s * 140
        for line_i in range(5):
            ly = base_y + line_i * 9
            page.draw_line((55, ly), (540, ly), color=(0, 0, 0), width=0.9)
        for bx in (55, 220, 380, 540):
            page.draw_line((bx, base_y), (bx, base_y + 36), color=(0, 0, 0), width=1.1)
    doc.save(path)
    doc.close()


def _render_skewed_noisy_png(pdf_path: str, png_path: str, angle: float = 1.2) -> None:
    doc = fitz.open(pdf_path)
    pix = doc[0].get_pixmap(dpi=220, colorspace=fitz.csGRAY)
    img = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width).copy()
    doc.close()

    h, w = img.shape
    mat = cv2.getRotationMatrix2D((w * 0.5, h * 0.5), angle, 1.0)
    rot = cv2.warpAffine(img, mat, (w, h), borderValue=255)
    rng = np.random.default_rng(42)
    noise = rng.integers(-6, 7, size=rot.shape, dtype=np.int16)
    noisy = np.clip(rot.astype(np.int16) + noise, 0, 255).astype(np.uint8)
    cv2.imwrite(png_path, noisy)


class TestJianpuOmrPipeline(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def _run_cli(self, *args: str) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            [sys.executable, WORKER_SCRIPT, *args],
            capture_output=True,
            text=True,
            encoding="utf-8",
            check=False,
        )

    def test_check_mode(self) -> None:
        proc = self._run_cli("--mode", "check")
        self.assertEqual(proc.returncode, 0, proc.stderr)
        data = json.loads(proc.stdout)
        self.assertTrue(data["ok"])

    def test_classify_staff_vs_jianpu(self) -> None:
        staff_pdf = os.path.join(self.tmp.name, "staff.pdf")
        jianpu_pdf = os.path.join(self.tmp.name, "jianpu.pdf")
        _make_western_staff_pdf(staff_pdf)
        _make_vector_single_melody_pdf(jianpu_pdf)

        r_staff = self._run_cli("--mode", "classify", "--input", staff_pdf)
        self.assertEqual(r_staff.returncode, 0, r_staff.stderr)
        self.assertEqual(json.loads(r_staff.stdout)["detectedMode"], "staff")

        r_jp = self._run_cli("--mode", "classify", "--input", jianpu_pdf)
        self.assertEqual(r_jp.returncode, 0, r_jp.stderr)
        self.assertEqual(json.loads(r_jp.stdout)["detectedMode"], "jianpu")

    def test_recognize_vector_single_melody_and_previews(self) -> None:
        pdf_path = os.path.join(self.tmp.name, "single.pdf")
        out_json = os.path.join(self.tmp.name, "out.json")
        preview_dir = os.path.join(self.tmp.name, "previews")
        _make_vector_single_melody_pdf(pdf_path)

        proc = self._run_cli(
            "--mode", "recognize",
            "--input", pdf_path,
            "--output-json", out_json,
            "--preview-dir", preview_dir,
            "--max-preview-bytes", str(512 * 1024),
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        with open(out_json, "r", encoding="utf-8") as f:
            res = json.load(f)

        self.assertEqual(res["key"], "1=G")
        self.assertEqual(res["timeSignature"], "4/4")
        self.assertEqual(res["bpm"], 84)
        self.assertIn("1'", res["jianpuText"])
        self.assertIn("5_", res["jianpuText"])
        self.assertIn("6_", res["jianpuText"])
        self.assertEqual(len(res["previewFiles"]), 1)
        self.assertLessEqual(res["previewFiles"][0]["bytes"], 512 * 1024)

    def test_recognize_vector_two_hand_piano(self) -> None:
        pdf_path = os.path.join(self.tmp.name, "twohand.pdf")
        out_json = os.path.join(self.tmp.name, "out2.json")
        _make_vector_two_hand_pdf(pdf_path)

        proc = self._run_cli(
            "--mode", "recognize",
            "--input", pdf_path,
            "--output-json", out_json,
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        with open(out_json, "r", encoding="utf-8") as f:
            res = json.load(f)

        self.assertEqual(res["trackCount"], 2)
        self.assertIn("RH:", res["jianpuText"])
        self.assertIn("LH:", res["jianpuText"])
        self.assertIn("1,", res["jianpuText"])

    def test_recognize_skewed_noisy_raster_png(self) -> None:
        pdf_path = os.path.join(self.tmp.name, "src.pdf")
        png_path = os.path.join(self.tmp.name, "skewed.png")
        out_json = os.path.join(self.tmp.name, "out_raster.json")
        preview_dir = os.path.join(self.tmp.name, "previews_png")
        _make_vector_single_melody_pdf(pdf_path)
        _render_skewed_noisy_png(pdf_path, png_path, angle=1.2)

        proc = self._run_cli(
            "--mode", "recognize",
            "--input", png_path,
            "--output-json", out_json,
            "--preview-dir", preview_dir,
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        with open(out_json, "r", encoding="utf-8") as f:
            res = json.load(f)

        # Must extract clean bars and notes from rasterized skewed PNG
        self.assertIn("|", res["jianpuText"])
        self.assertIn("5", res["jianpuText"])
        self.assertIn("0", res["jianpuText"])
        self.assertEqual(len(res["previewFiles"]), 1)


if __name__ == "__main__":
    unittest.main()
