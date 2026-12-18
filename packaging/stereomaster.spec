# -*- mode: python ; coding: utf-8 -*-
# PyInstaller spec for AI Stereo Studio Standalone Windows Desktop Executable

block_cipher = None

a = Analysis(
    ['../desktop/ai_stereo_studio.py'],
    pathex=['../desktop', '../engine'],
    binaries=[],
    datas=[('../dist', 'web_dist'), ('../samples', 'samples'), ('../models', 'models')],
    hiddenimports=['PySide6', 'numpy', 'scipy.signal', 'soundfile', 'librosa', 'torch', 'demucs'],
    hookspath=[],
    runtime_hooks=[],
    excludes=[],
    win_no_prefer_redirects=False,
    win_private_assemblies=False,
    cipher=block_cipher,
    noarchive=False,
)

pyz = PYZ(a.pure, a.zipped_data, cipher=block_cipher)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name='AIStereoStudio',
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=True,
    console=False,
)

coll = COLLECT(
    exe,
    a.binaries,
    a.zipfiles,
    a.datas,
    strip=False,
    upx=True,
    upx_exclude=[],
    name='AIStereoStudio',
)
