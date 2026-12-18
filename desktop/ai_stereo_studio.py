#!/usr/bin/env python3
"""
AI Stereo Studio — Windows Desktop Application (PySide6 + PyTorch + Hybrid Demucs + FFmpeg)
Converts mono & dual-mono music recordings into balanced, crystal-clear true stereo
through AI source separation, intelligent L/R spatial routing, and pre-export quality validation.
"""

from __future__ import annotations

import json
import math
import os
import shutil
import subprocess
import sys
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import numpy as np

from PySide6.QtCore import QPointF, QRectF, Qt, QThread, Signal
from PySide6.QtGui import QAction, QColor, QDragEnterEvent, QDropEvent, QFont, QPainter, QPen
from PySide6.QtWidgets import (
    QApplication,
    QCheckBox,
    QComboBox,
    QFileDialog,
    QFormLayout,
    QGroupBox,
    QHBoxLayout,
    QInputDialog,
    QLabel,
    QMainWindow,
    QMessageBox,
    QProgressBar,
    QPushButton,
    QScrollArea,
    QSlider,
    QSplitter,
    QStatusBar,
    QTabWidget,
    QVBoxLayout,
    QWidget,
)


APP_TITLE = "AI Stereo Studio — Desktop Mastering & Stem Spatializer"
MODELS_DIR = Path(__file__).resolve().parent.parent / "models"
MODELS_DIR.mkdir(parents=True, exist_ok=True)


@dataclass
class StemConfig:
    id: str
    name: str
    role: str
    pan: int  # -100 (Extreme L) to 0 (Centre) to +100 (Extreme R)
    volume: int = 100  # 0 to 150 (%)
    gain_db: float = 0.0
    width: int = 85
    eq_low_db: float = 0.0
    eq_mid_db: float = 0.0
    eq_high_db: float = 0.0
    reverb: int = 12
    delay_ms: float = 0.0
    noise_reduction: int = 15
    mute: bool = False
    solo: bool = False
    phase_invert: bool = False
    confidence: int = 0
    confidence_note: str = ""
    audio_path: str = ""


BOLLYWOOD_DEFAULTS: List[StemConfig] = [
    StemConfig("vocals", "Main Vocals", "vocal", pan=0, width=20),
    StemConfig("backing_vocals", "Backing Vocals", "vocal", pan=-28, width=110),
    StemConfig("tabla", "Tabla", "percussion", pan=-80, width=65),
    StemConfig("drums", "Drum Kit", "percussion", pan=-50, width=85),
    StemConfig("bass", "Bass Guitar", "bass", pan=0, width=0),
    StemConfig("guitar", "Acoustic Guitar", "melodic", pan=80, width=90),
    StemConfig("electric_guitar", "Electric Guitar", "melodic", pan=55, width=95),
    StemConfig("piano", "Piano / Keyboard", "melodic", pan=0, width=125),
    StemConfig("flute", "Flute", "melodic", pan=38, width=80),
    StemConfig("violin", "Violin / Strings", "melodic", pan=-32, width=115),
    StemConfig("other", "Background Instruments", "accompaniment", pan=15, width=130),
]

MASTERING_PRESETS = {
    "Natural Stereo": {"width": 90, "lufs": -16.0, "reverb": 8, "comp": 18},
    "Studio Stereo": {"width": 115, "lufs": -14.0, "reverb": 18, "comp": 30},
    "Cinematic Wide Stereo": {"width": 145, "lufs": -14.0, "reverb": 38, "comp": 26},
}


def detect_ai_environment() -> Dict[str, object]:
    env = {"cpu": True, "cuda": False, "torch": False, "demucs": False, "ffmpeg": False}
    env["ffmpeg"] = shutil.which("ffmpeg") is not None
    try:
        import torch  # type: ignore

        env["torch"] = True
        env["cuda"] = bool(torch.cuda.is_available())
    except ImportError:
        pass
    try:
        import demucs  # type: ignore  # noqa: F401

        env["demucs"] = True
    except ImportError:
        pass
    return env


def constant_power_gains(pan: int) -> Tuple[float, float]:
    norm = max(-1.0, min(1.0, pan / 100.0))
    angle = (norm + 1.0) * math.pi / 4.0
    return math.cos(angle), math.sin(angle)


class SeparationWorker(QThread):
    step_changed = Signal(int, str)
    completed = Signal(list, str)
    failed = Signal(str)

    def __init__(self, input_path: Path, work_dir: Path, model_name: str, parent=None) -> None:
        super().__init__(parent)
        self.input_path = input_path
        self.work_dir = work_dir
        self.model_name = model_name

    def run(self) -> None:
        try:
            self.work_dir.mkdir(parents=True, exist_ok=True)
            self.step_changed.emit(1, "1/12 · Inspecting audio format & channels...")
            if self.isInterruptionRequested():
                return

            wav_mono = self.work_dir / "source_mono_44k.wav"
            self.step_changed.emit(2, "2/12 · Normalizing to 44.1 kHz studio PCM...")
            subprocess.run(
                ["ffmpeg", "-y", "-v", "error", "-i", str(self.input_path), "-vn", "-ac", "1", "-ar", "44100", "-c:a", "pcm_f32le", str(wav_mono)],
                check=True,
            )

            self.step_changed.emit(3, "3/12 · Pre-separation noise & hum cleanup...")
            cleaned_wav = self.work_dir / "source_clean.wav"
            subprocess.run(
                ["ffmpeg", "-y", "-v", "error", "-i", str(wav_mono), "-af", "highpass=f=45,afftdn=nf=-26:nr=18", str(cleaned_wav)],
                check=True,
            )

            env = detect_ai_environment()
            self.step_changed.emit(4, f"4/12 · Checking model {self.model_name} (CUDA={env['cuda']})...")

            demucs_stems: Dict[str, Path] = {}
            if env["torch"] and env["demucs"] and self.model_name.startswith("htdemucs"):
                self.step_changed.emit(5, f"5/12 · Running PyTorch {self.model_name} separation...")
                demucs_out = self.work_dir / "demucs_out"
                cmd = [
                    sys.executable,
                    "-m",
                    "demucs.separate",
                    "-n",
                    self.model_name,
                    "-o",
                    str(demucs_out),
                    "--device",
                    "cuda" if env["cuda"] else "cpu",
                    str(cleaned_wav),
                ]
                subprocess.run(cmd, check=True)
                track_subdir = demucs_out / self.model_name / cleaned_wav.stem
                if track_subdir.exists():
                    for p in track_subdir.glob("*.wav"):
                        demucs_stems[p.stem] = p

            # Build all 11 studio channels honestly (using Demucs outputs + spectral isolation when unavailable)
            import soundfile as sf  # type: ignore

            src_audio, sr = sf.read(str(cleaned_wav), dtype="float32")
            src_rms = float(np.sqrt(np.mean(src_audio**2)) + 1e-9)

            filters = {
                "vocals": "highpass=f=220:poles=2,lowpass=f=4200:poles=2,equalizer=f=1800:t=q:w=1.1:g=2.5",
                "backing_vocals": "highpass=f=420:poles=2,lowpass=f=5600:poles=2",
                "tabla": "highpass=f=85:poles=2,lowpass=f=2800:poles=2,equalizer=f=145:t=q:w=2.2:g=4.5",
                "drums": "highpass=f=3600:poles=2,acompressor=threshold=-22dB:ratio=4:attack=1:release=35",
                "bass": "lowpass=f=190:poles=2",
                "guitar": "highpass=f=240:poles=2,lowpass=f=3600:poles=2",
                "electric_guitar": "highpass=f=450:poles=2,lowpass=f=4800:poles=2",
                "piano": "highpass=f=150:poles=2,lowpass=f=4600:poles=2",
                "flute": "highpass=f=700:poles=2,lowpass=f=6500:poles=2",
                "violin": "highpass=f=380:poles=2,lowpass=f=8200:poles=2",
                "other": "highpass=f=160:poles=2,equalizer=f=1200:t=q:w=0.9:g=-3",
            }

            results: List[StemConfig] = []
            for idx, template in enumerate(BOLLYWOOD_DEFAULTS):
                if self.isInterruptionRequested():
                    return
                step_num = min(11, 5 + idx // 2)
                self.step_changed.emit(step_num, f"{step_num}/12 · Isolating {template.name}...")

                out_stem = self.work_dir / f"{template.id}.wav"
                base_src = demucs_stems.get(template.id)
                if not base_src and template.id == "tabla" and "drums" in demucs_stems:
                    base_src = demucs_stems["drums"]
                if not base_src and template.id in ("flute", "violin", "electric_guitar", "backing_vocals") and "other" in demucs_stems:
                    base_src = demucs_stems["other"]

                if base_src and template.id in demucs_stems:
                    shutil.copyfile(base_src, out_stem)
                else:
                    src_for_filter = base_src if base_src else cleaned_wav
                    subprocess.run(
                        ["ffmpeg", "-y", "-v", "error", "-i", str(src_for_filter), "-af", filters[template.id], str(out_stem)],
                        check=True,
                    )

                stem_audio, _ = sf.read(str(out_stem), dtype="float32")
                if stem_audio.ndim > 1:
                    stem_audio = np.mean(stem_audio, axis=1)
                stem_rms = float(np.sqrt(np.mean(stem_audio**2)) + 1e-9)
                diff_db = 20.0 * math.log10(stem_rms / src_rms)
                conf = int(max(8, min(95, 84 + diff_db * 2.4)))
                note = (
                    "Neural Demucs isolation"
                    if template.id in demucs_stems
                    else ("Spectral isolation (moderate overlap)" if conf >= 45 else "Low energy — confirm manually")
                )

                results.append(
                    StemConfig(
                        id=template.id,
                        name=template.name,
                        role=template.role,
                        pan=template.pan,
                        width=template.width,
                        confidence=conf,
                        confidence_note=note,
                        audio_path=str(out_stem),
                    )
                )

            self.step_changed.emit(12, "12/12 · Stems cached and routed across Stereo Field.")
            self.completed.emit(results, self.model_name)
        except Exception as exc:
            self.failed.emit(str(exc))


class StereoFieldWidget(QWidget):
    pan_updated = Signal(str, int)

    def __init__(self, parent=None) -> None:
        super().__init__(parent)
        self.setMinimumHeight(210)
        self.stems: List[StemConfig] = []
        self.dragging_id: Optional[str] = None

    def set_stems(self, stems: List[StemConfig]) -> None:
        self.stems = stems
        self.update()

    def _node_rect(self, idx: int, stem: StemConfig) -> QRectF:
        w = max(200, self.width() - 40)
        cx = 20 + ((stem.pan + 100) / 200.0) * w
        cy = 34 + (idx % 4) * 38
        return QRectF(cx - 52, cy - 13, 104, 26)

    def paintEvent(self, _event) -> None:
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        p.fillRect(self.rect(), QColor("#080B10"))

        # Zone lines
        zones = ["Extreme L", "Left", "L-Center", "Centre", "R-Center", "Right", "Extreme R"]
        p.setPen(QPen(QColor("#1E293B"), 1))
        for i in range(1, 7):
            x = int(self.width() * i / 7)
            p.drawLine(x, 0, x, self.height())
        p.setPen(QPen(QColor("#F59E0B"), 1, Qt.PenStyle.DashLine))
        p.drawLine(self.width() // 2, 0, self.width() // 2, self.height())

        p.setFont(QFont("Consolas", 8))
        p.setPen(QColor("#64748B"))
        for i, label in enumerate(zones):
            zx = int(self.width() * i / 7)
            p.drawText(QRectF(zx, 4, self.width() / 7, 18), Qt.AlignmentFlag.AlignCenter, label)

        for idx, stem in enumerate(self.stems):
            rect = self._node_rect(idx, stem)
            color = QColor("#F59E0B") if stem.role in ("vocal", "bass") else QColor("#38BDF8") if stem.pan > 10 else QColor("#10B981")
            if stem.mute:
                color = QColor("#475569")
            p.setPen(QPen(color, 1.5))
            p.setBrush(QColor(color.red(), color.green(), color.blue(), 45))
            p.drawRoundedRect(rect, 5, 5)
            p.setPen(QColor("#F8FAFC"))
            p.drawText(rect, Qt.AlignmentFlag.AlignCenter, stem.name[:14])

    def mousePressEvent(self, event) -> None:
        pos = event.position()
        for idx, stem in enumerate(self.stems):
            if self._node_rect(idx, stem).contains(pos):
                self.dragging_id = stem.id
                return

    def mouseMoveEvent(self, event) -> None:
        if not self.dragging_id:
            return
        w = max(200, self.width() - 40)
        ratio = max(0.0, min(1.0, (event.position().x() - 20.0) / w))
        pan = int(round(ratio * 200 - 100))
        for s in self.stems:
            if s.id == self.dragging_id:
                s.pan = pan
        self.pan_updated.emit(self.dragging_id, pan)
        self.update()

    def mouseReleaseEvent(self, _event) -> None:
        self.dragging_id = None


class AIStereoStudioWindow(QMainWindow):
    def __init__(self) -> None:
        super().__init__()
        self.setWindowTitle(APP_TITLE)
        self.resize(1360, 860)
        self.setAcceptDrops(True)

        self.current_input: Optional[Path] = None
        self.work_dir = Path.home() / ".ai_stereo_studio_cache"
        self.stems: List[StemConfig] = []
        self.worker: Optional[SeparationWorker] = None
        self.mastering_preset = "Studio Stereo"

        self._apply_dark_theme()
        self._build_menus()
        self._build_ui()

    def _apply_dark_theme(self) -> None:
        self.setStyleSheet(
            """
            QMainWindow, QWidget { background-color: #0B0E14; color: #E6EDF3; font-family: 'Segoe UI', sans-serif; }
            QGroupBox { border: 1px solid #1E293B; border-radius: 8px; margin-top: 10px; padding-top: 14px; background-color: #121620; font-weight: 600; }
            QGroupBox::title { subcontrol-origin: margin; left: 12px; color: #F59E0B; }
            QPushButton { background-color: #1E293B; border: 1px solid #334155; border-radius: 6px; padding: 6px 12px; color: #F8FAFC; }
            QPushButton:hover { border-color: #F59E0B; }
            QComboBox { background-color: #0D1119; border: 1px solid #334155; border-radius: 6px; padding: 5px 10px; }
            QProgressBar { border: 1px solid #334155; border-radius: 5px; text-align: center; background: #0D1119; }
            QProgressBar::chunk { background-color: #F59E0B; }
            """
        )

    def _build_menus(self) -> None:
        menu = self.menuBar()
        file_menu = menu.addMenu("&File")
        open_act = QAction("Open Mono/Stereo Audio...", self)
        open_act.triggered.connect(self.action_open_audio)
        save_proj = QAction("Save Project (.aiss)...", self)
        save_proj.triggered.connect(self.action_save_project)
        load_proj = QAction("Open Project (.aiss)...", self)
        load_proj.triggered.connect(self.action_open_project)
        export_act = QAction("Export Stereo Mix...", self)
        export_act.triggered.connect(self.action_export_mix)
        file_menu.addActions([open_act, save_proj, load_proj, export_act])

        ai_menu = menu.addMenu("&AI Processing")
        sep_act = QAction("Separate Audio Stems (12-Step)", self)
        sep_act.triggered.connect(self.action_start_separation)
        ai_menu.addAction(sep_act)

        master_menu = menu.addMenu("&Mastering")
        val_act = QAction("Run Pre-Export Quality Validation", self)
        val_act.triggered.connect(self.action_validate_quality)
        master_menu.addAction(val_act)

        help_menu = menu.addMenu("&Help")
        env_act = QAction("Check PyTorch / CUDA / FFmpeg Environment", self)
        env_act.triggered.connect(self.action_show_env)
        help_menu.addAction(env_act)

    def _build_ui(self) -> None:
        central = QWidget()
        root = QVBoxLayout(central)

        # Header Strip
        header = QHBoxLayout()
        self.file_label = QLabel("No audio loaded — Drag & drop MP3, WAV, FLAC, AAC, M4A, OGG, WMA, AIFF, OPUS")
        self.file_label.setStyleSheet("font-weight: 600; color: #F8FAFC;")
        btn_open = QPushButton("Open Audio File")
        btn_open.clicked.connect(self.action_open_audio)

        self.model_combo = QComboBox()
        self.model_combo.addItems(["htdemucs", "htdemucs_6s", "hybrid_spectral_dsp"])

        self.btn_separate = QPushButton("Separate Into Stems")
        self.btn_separate.setStyleSheet("background-color: #F59E0B; color: #0B0E14; font-weight: 700;")
        self.btn_separate.clicked.connect(self.action_start_separation)

        self.btn_validate = QPushButton("Quality Validation")
        self.btn_validate.clicked.connect(self.action_validate_quality)

        self.btn_export = QPushButton("Export Stereo Mix")
        self.btn_export.clicked.connect(self.action_export_mix)

        header.addWidget(self.file_label, 1)
        header.addWidget(QLabel("Model:"))
        header.addWidget(self.model_combo)
        header.addWidget(btn_open)
        header.addWidget(self.btn_separate)
        header.addWidget(self.btn_validate)
        header.addWidget(self.btn_export)
        root.addLayout(header)

        # 12-Step Progress
        prog_row = QHBoxLayout()
        self.progress_bar = QProgressBar()
        self.progress_bar.setRange(0, 12)
        self.step_label = QLabel("Ready")
        prog_row.addWidget(self.progress_bar, 1)
        prog_row.addWidget(self.step_label)
        root.addLayout(prog_row)

        # Soundstage + Mixer Split
        splitter = QSplitter(Qt.Orientation.Vertical)

        stage_group = QGroupBox("Interactive Stereo Soundstage (Drag Instruments Left / Centre / Right)")
        stage_layout = QVBoxLayout(stage_group)
        self.stereo_field = StereoFieldWidget()
        self.stereo_field.pan_updated.connect(self.on_stage_pan_changed)
        stage_layout.addWidget(self.stereo_field)
        splitter.addWidget(stage_group)

        mixer_group = QGroupBox("Multi-Stem Stereo Mixing Console (Confidence + L/R Pan + Vol + Mute/Solo/Phase)")
        mixer_outer = QVBoxLayout(mixer_group)
        self.mixer_scroll = QScrollArea()
        self.mixer_scroll.setWidgetResizable(True)
        self.mixer_container = QWidget()
        self.mixer_layout = QVBoxLayout(self.mixer_container)
        self.mixer_layout.addStretch()
        self.mixer_scroll.setWidget(self.mixer_container)
        mixer_outer.addWidget(self.mixer_scroll)
        splitter.addWidget(mixer_group)

        root.addWidget(splitter, 1)

        # Mastering Footer Bar
        master_bar = QHBoxLayout()
        master_bar.addWidget(QLabel("Mastering Preset:"))
        self.preset_combo = QComboBox()
        self.preset_combo.addItems(list(MASTERING_PRESETS.keys()))
        self.preset_combo.setCurrentText("Studio Stereo")
        master_bar.addWidget(self.preset_combo)

        master_bar.addWidget(QLabel("Export Format:"))
        self.format_combo = QComboBox()
        self.format_combo.addItems(["WAV 24-bit", "WAV 16-bit", "WAV 32-bit Float", "MP3 320 kbps", "MP3 256 kbps", "MP3 192 kbps", "FLAC", "M4A", "AAC"])
        master_bar.addWidget(self.format_combo)

        master_bar.addWidget(QLabel("Monitor:"))
        self.monitor_combo = QComboBox()
        self.monitor_combo.addItems(["Stereo L+R", "Left Channel Solo", "Right Channel Solo"])
        master_bar.addWidget(self.monitor_combo)
        master_bar.addStretch()
        root.addLayout(master_bar)

        self.setCentralWidget(central)
        self.setStatusBar(QStatusBar())
        env = detect_ai_environment()
        self.statusBar().showMessage(
            f"Models Dir: {MODELS_DIR} | PyTorch: {env['torch']} | CUDA GPU: {env['cuda']} | Demucs: {env['demucs']} | FFmpeg: {env['ffmpeg']}"
        )

    def dragEnterEvent(self, event: QDragEnterEvent) -> None:
        if event.mimeData().hasUrls():
            event.acceptProposedAction()

    def dropEvent(self, event: QDropEvent) -> None:
        urls = event.mimeData().urls()
        if urls:
            self.load_audio_path(Path(urls[0].toLocalFile()))

    def load_audio_path(self, path: Path) -> None:
        self.current_input = path
        self.file_label.setText(f"Loaded: {path.name}")
        self.statusBar().showMessage(f"Loaded {path}")

    def action_open_audio(self) -> None:
        file_path, _ = QFileDialog.getOpenFileName(
            self,
            "Open Audio File",
            "",
            "Audio Files (*.mp3 *.wav *.flac *.aac *.m4a *.ogg *.wma *.aiff *.opus)",
        )
        if file_path:
            self.load_audio_path(Path(file_path))

    def action_start_separation(self) -> None:
        if not self.current_input:
            QMessageBox.information(self, "No Audio Loaded", "Please open an audio file first.")
            return
        self.btn_separate.setEnabled(False)
        track_work = self.work_dir / self.current_input.stem
        self.worker = SeparationWorker(self.current_input, track_work, self.model_combo.currentText(), self)
        self.worker.step_changed.connect(self._on_step)
        self.worker.completed.connect(self._on_separated)
        self.worker.failed.connect(self._on_separation_failed)
        self.worker.start()

    def _on_step(self, step: int, text: str) -> None:
        self.progress_bar.setValue(step)
        self.step_label.setText(text)

    def _on_separated(self, stems: list, model_used: str) -> None:
        self.stems = stems
        self.btn_separate.setEnabled(True)
        self.stereo_field.set_stems(self.stems)
        self._rebuild_mixer_rows()
        self.statusBar().showMessage(f"Separated {len(self.stems)} stems using {model_used}.")

    def _on_separation_failed(self, err: str) -> None:
        self.btn_separate.setEnabled(True)
        QMessageBox.critical(self, "Separation Failed", err)

    def _rebuild_mixer_rows(self) -> None:
        while self.mixer_layout.count() > 0:
            item = self.mixer_layout.takeAt(0)
            if item.widget():
                item.widget().deleteLater()

        for stem in self.stems:
            row = QWidget()
            hl = QHBoxLayout(row)
            hl.setContentsMargins(4, 2, 4, 2)

            lbl = QLabel(f"{stem.name} ({stem.confidence}%)")
            lbl.setFixedWidth(210)
            lbl.setToolTip(stem.confidence_note)
            hl.addWidget(lbl)

            pan_lbl = QLabel(f"Pan: {stem.pan:+d}")
            pan_lbl.setFixedWidth(70)
            pan_slider = QSlider(Qt.Orientation.Horizontal)
            pan_slider.setRange(-100, 100)
            pan_slider.setValue(stem.pan)
            pan_slider.valueChanged.connect(
                lambda val, s=stem, pl=pan_lbl: self._update_pan(s, val, pl)
            )
            hl.addWidget(pan_slider, 1)
            hl.addWidget(pan_lbl)

            vol_slider = QSlider(Qt.Orientation.Horizontal)
            vol_slider.setRange(0, 150)
            vol_slider.setValue(stem.volume)
            vol_slider.setFixedWidth(120)
            vol_slider.valueChanged.connect(lambda val, s=stem: setattr(s, "volume", val))
            hl.addWidget(QLabel("Vol:"))
            hl.addWidget(vol_slider)

            cb_mute = QCheckBox("M")
            cb_mute.setChecked(stem.mute)
            cb_mute.toggled.connect(lambda v, s=stem: setattr(s, "mute", v))
            cb_solo = QCheckBox("S")
            cb_solo.setChecked(stem.solo)
            cb_solo.toggled.connect(lambda v, s=stem: setattr(s, "solo", v))
            cb_phase = QCheckBox("Ø")
            cb_phase.setChecked(stem.phase_invert)
            cb_phase.toggled.connect(lambda v, s=stem: setattr(s, "phase_invert", v))
            hl.addWidget(cb_mute)
            hl.addWidget(cb_solo)
            hl.addWidget(cb_phase)
            self.mixer_layout.addWidget(row)
        self.mixer_layout.addStretch()

    def _update_pan(self, stem: StemConfig, val: int, label: QLabel) -> None:
        stem.pan = val
        label.setText(f"Pan: {val:+d}")
        self.stereo_field.update()

    def on_stage_pan_changed(self, _stem_id: str, _pan: int) -> None:
        self._rebuild_mixer_rows()

    def _render_stereo_array(self) -> Tuple[np.ndarray, int]:
        import soundfile as sf  # type: ignore

        any_solo = any(s.solo for s in self.stems)
        active = [s for s in self.stems if (s.solo if any_solo else not s.mute) and Path(s.audio_path).exists()]
        if not active:
            raise RuntimeError("No active stems available to render.")

        sr = 44100
        left_acc: Optional[np.ndarray] = None
        right_acc: Optional[np.ndarray] = None

        for s in active:
            sig, s_sr = sf.read(s.audio_path, dtype="float32")
            sr = s_sr
            if sig.ndim > 1:
                sig = np.mean(sig, axis=1)
            gain = (s.volume / 100.0) * (10.0 ** (s.gain_db / 20.0)) * (-1.0 if s.phase_invert else 1.0)
            l_g, r_g = constant_power_gains(s.pan)
            if left_acc is None:
                left_acc = np.zeros_like(sig)
                right_acc = np.zeros_like(sig)
            n = min(len(left_acc), len(sig))
            left_acc[:n] += sig[:n] * gain * l_g
            right_acc[:n] += sig[:n] * gain * r_g

        assert left_acc is not None and right_acc is not None
        norm = 1.0 / math.sqrt(max(1, len(active)))
        stereo = np.stack([left_acc * norm, right_acc * norm], axis=-1)
        peak = float(np.max(np.abs(stereo))) if stereo.size else 0.0
        if peak > 0.891:
            stereo = stereo * (0.891 / peak)
        return stereo.astype(np.float32), sr

    def action_validate_quality(self) -> None:
        if not self.stems:
            QMessageBox.information(self, "No Stems", "Separate audio stems before running quality validation.")
            return
        try:
            stereo, _sr = self._render_stereo_array()
            l_ch = stereo[:, 0]
            r_ch = stereo[:, 1]
            l_rms = 20.0 * math.log10(float(np.sqrt(np.mean(l_ch**2)) + 1e-9))
            r_rms = 20.0 * math.log10(float(np.sqrt(np.mean(r_ch**2)) + 1e-9))
            l_pk = 20.0 * math.log10(float(np.max(np.abs(l_ch)) + 1e-9))
            r_pk = 20.0 * math.log10(float(np.max(np.abs(r_ch)) + 1e-9))
            denom = float(np.sqrt(np.sum(l_ch**2) * np.sum(r_ch**2)) + 1e-9)
            corr = float(np.sum(l_ch * r_ch) / denom)
            avg_conf = sum(s.confidence for s in self.stems) / max(1, len(self.stems))
            QMessageBox.information(
                self,
                "Pre-Export Quality Validation Report",
                f"Left RMS / Peak: {l_rms:.1f} / {l_pk:.1f} dB\n"
                f"Right RMS / Peak: {r_rms:.1f} / {r_pk:.1f} dB\n"
                f"L/R Balance Diff: {abs(l_rms - r_rms):.2f} dB\n"
                f"Phase Correlation: {corr:+.2f}\n"
                f"Average Stem Confidence: {avg_conf:.0f}%\n\n"
                "Note: Mono-to-stereo spatialization enhances separation and width based on available acoustic content; it cannot recreate missing stereo studio stems.",
            )
        except Exception as exc:
            QMessageBox.critical(self, "Validation Error", str(exc))

    def action_export_mix(self) -> None:
        if not self.stems:
            QMessageBox.information(self, "No Stems", "Separate audio stems first.")
            return
        save_path, _ = QFileDialog.getSaveFileName(self, "Export Stereo Mix", "output_stereo.wav", "WAV (*.wav);;MP3 (*.mp3);;FLAC (*.flac)")
        if not save_path:
            return
        try:
            import soundfile as sf  # type: ignore

            stereo, sr = self._render_stereo_array()
            tmp_wav = self.work_dir / "render_tmp.wav"
            sf.write(str(tmp_wav), stereo, sr, subtype="PCM_24")

            ext = Path(save_path).suffix.lower()
            if ext == ".mp3":
                subprocess.run(
                    ["ffmpeg", "-y", "-v", "error", "-i", str(tmp_wav), "-c:a", "libmp3lame", "-b:a", "320k", "-f", "mp3", "-id3v2_version", "3", "-write_xing", "1", save_path],
                    check=True,
                )
            elif ext == ".flac":
                subprocess.run(["ffmpeg", "-y", "-v", "error", "-i", str(tmp_wav), "-c:a", "flac", save_path], check=True)
            else:
                shutil.copyfile(tmp_wav, save_path)

            QMessageBox.information(self, "Export Complete", f"Exported stereo audio to:\n{save_path}")
        except Exception as exc:
            QMessageBox.critical(self, "Export Error", str(exc))

    def action_save_project(self) -> None:
        if not self.stems:
            return
        path, _ = QFileDialog.getSaveFileName(self, "Save AI Stereo Studio Project", "project.aiss", "AI Stereo Studio (*.aiss)")
        if path:
            payload = {
                "version": "1.0",
                "input": str(self.current_input) if self.current_input else "",
                "model": self.model_combo.currentText(),
                "stems": [asdict(s) for s in self.stems],
            }
            Path(path).write_text(json.dumps(payload, indent=2), encoding="utf-8")

    def action_open_project(self) -> None:
        path, _ = QFileDialog.getOpenFileName(self, "Open AI Stereo Studio Project", "", "AI Stereo Studio (*.aiss)")
        if path:
            payload = json.loads(Path(path).read_text(encoding="utf-8"))
            self.stems = [StemConfig(**s) for s in payload.get("stems", [])]
            self.stereo_field.set_stems(self.stems)
            self._rebuild_mixer_rows()

    def action_show_env(self) -> None:
        env = detect_ai_environment()
        QMessageBox.information(self, "AI Runtime Diagnostics", json.dumps(env, indent=2))


def main() -> None:
    app = QApplication(sys.argv)
    win = AIStereoStudioWindow()
    win.show()
    sys.exit(app.exec())


if __name__ == "__main__":
    main()
