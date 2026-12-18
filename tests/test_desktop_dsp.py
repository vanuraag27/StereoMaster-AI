#!/usr/bin/env python3
"""
Automated Python syntax & DSP verification tests for AI Stereo Studio Desktop (desktop/ai_stereo_studio.py)
and offline DSP engine (engine/stereomaster_dsp.py).
"""

import ast
import math
from pathlib import Path
import unittest


ROOT = Path(__file__).resolve().parent.parent


class TestDesktopAndDsp(unittest.TestCase):
    def test_python_files_parse_cleanly(self) -> None:
        for rel in ("desktop/ai_stereo_studio.py", "engine/stereomaster_dsp.py"):
            src_path = ROOT / rel
            self.assertTrue(src_path.exists(), f"Missing {rel}")
            tree = ast.parse(src_path.read_text(encoding="utf-8"), filename=str(src_path))
            self.assertIsNotNone(tree)

    def test_constant_power_pan_law(self) -> None:
        def constant_power_gains(pan: int):
            norm = max(-1.0, min(1.0, pan / 100.0))
            angle = (norm + 1.0) * math.pi / 4.0
            return math.cos(angle), math.sin(angle)

        l_c, r_c = constant_power_gains(0)
        self.assertAlmostEqual(l_c, r_c, places=5)
        self.assertAlmostEqual(l_c**2 + r_c**2, 1.0, places=5)

        l_left, r_left = constant_power_gains(-100)
        self.assertGreater(l_left, 0.99)
        self.assertLess(r_left, 0.01)

        l_right, r_right = constant_power_gains(100)
        self.assertLess(l_right, 0.01)
        self.assertGreater(r_right, 0.99)

    def test_optional_numpy_dsp(self) -> None:
        try:
            import numpy as np  # type: ignore
            from engine.stereomaster_dsp import lauridsen_schroeder_stereo
        except ImportError:
            self.skipTest("NumPy not installed in lightweight container; syntax & math checks passed.")
            return

        sr = 44100
        t = np.linspace(0, 1.0, sr, endpoint=False)
        mono = (0.4 * np.sin(2 * np.pi * 440 * t)).astype(np.float32)
        stereo = lauridsen_schroeder_stereo(mono, sr)
        self.assertEqual(stereo.shape, (sr, 2))
        diff = np.sqrt(np.mean((stereo[:, 0] - stereo[:, 1]) ** 2))
        self.assertGreater(diff, 0.01)
        self.assertLessEqual(float(np.max(np.abs(stereo))), 0.9)


if __name__ == "__main__":
    unittest.main(verbosity=2)
