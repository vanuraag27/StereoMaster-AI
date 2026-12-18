# AI Stereo Studio (StereoMaster AI)

**AI-Powered Mono-to-Stereo Conversion, Musical Instrument Separation & Crystal-Clear Mastering Suite**

## Overview

**AI Stereo Studio** transforms mono and dual-mono music/speech recordings into balanced, phase-coherent, immersive true stereo. Rather than duplicating a mono signal into Left and Right channels, the studio separates vocals, tabla, drum kit, bass guitar, acoustic/electric guitars, piano, flute, violin, and accompaniment into individual stems, reports honest measured confidence scores, and spatially routes them across the stereo soundstage.

### Key Capabilities
- **Multi-Stem Source Separation**: 12-step automatic workflow supporting Hybrid Demucs (`htdemucs`, `htdemucs_6s`) with PyTorch CPU/CUDA on Windows desktop and FFmpeg Hybrid Spectral Isolation offline in the browser/server.
- **Interactive Stereo Field & Stem Console**: Drag instruments across 7 panning zones (`100% Left -> Centre -> 100% Right`), keep Main Vocals and Bass centered, audit `Left Channel Solo` / `Right Channel Solo` / `Stereo L+R`, and apply independent volume, gain, EQ, reverb, delay, denoise, mute, solo, and phase invert (`Ø`).
- **Mastering & Quality Validation Gate**: 3 Mastering Presets (`Natural Stereo`, `Studio Stereo`, `Cinematic Wide Stereo`), 10-band EQ, EBU R128 loudness normalization, clipping prevention, and a Pre-Export Quality Validation Inspector checking L/R RMS & Peaks, L/R balance difference, phase correlation, silence/dropouts, and separation confidence.
- **Project Management & Exports**: Save/open `.aiss` projects, save custom mixing presets, and export `Final Stereo Mix`, `Left Channel Only`, `Right Channel Only`, or `Individual Separated Stems` in WAV (16/24/32f), MP3 (128/192/256/320 with Windows-compatible ID3v2.3 headers), FLAC, AAC, or M4A at 44.1 / 48 / 88.2 / 96 kHz.

## Architecture

- **Web Studio**: React 19 + TypeScript + Tailwind CSS + real-time multi-stem Web Audio engine (`src/audio/webAudioEngine.ts`) + Express + FFmpeg backend (`server.ts`, `server/audioEngine.ts`, `server/stemEngine.ts`).
- **Windows Desktop GUI**: `desktop/ai_stereo_studio.py` built with **PySide6 + PyTorch + Hybrid Demucs + librosa + SoundFile + NumPy/SciPy** (`desktop/requirements_desktop.txt`).
- **Offline Python DSP Core**: `engine/stereomaster_dsp.py`.
- **Automated Test Suite**: `tests/test_audio_pipeline.mjs` (covers all 8 mono/stereo acoustic scenarios) and `tests/test_desktop_dsp.py`.

## Running Locally

### Web Studio (Port 3000)
```bash
npm install
npm run dev
```
Open `http://localhost:3000`.

### Windows Desktop GUI (PySide6 + PyTorch + Demucs)
```bash
pip install -r desktop/requirements_desktop.txt
python desktop/ai_stereo_studio.py
```

### Windows Portable & Installer (.exe)
Run `packaging\build_windows.bat` on Windows with Python 3.11+, FFmpeg, and PyInstaller installed.

### Automated Tests
```bash
node tests/test_audio_pipeline.mjs
python3 tests/test_desktop_dsp.py
```
