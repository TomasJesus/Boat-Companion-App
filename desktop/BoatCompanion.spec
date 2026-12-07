# PyInstaller recipe for the desktop executable (one file). Built by build.py; see README.md.
# Bundles: the backend (backend/), its Python packages and the built frontend (frontend/dist).

from pathlib import Path

from PyInstaller.utils.hooks import collect_submodules

ROOT = Path(SPECPATH).parent  # the repository root (this file is in desktop/)

a = Analysis(
    [str(ROOT / "desktop" / "launcher.py")],
    pathex=[str(ROOT / "backend")],
    datas=[(str(ROOT / "frontend" / "dist"), "frontend")],  # served by the backend (app/launch.py)
    # uvicorn picks its HTTP / WebSocket parts at run time, so PyInstaller cannot see them.
    # bleak is imported only with --ble and picks its Windows (winrt) backend at run time.
    hiddenimports=collect_submodules("uvicorn") + collect_submodules("websockets")
    + collect_submodules("bleak") + collect_submodules("winrt"),
    excludes=["pytest", "_pytest", "tkinter", "PyInstaller"],
    noarchive=False,
)
pyz = PYZ(a.pure)
exe = EXE(
    pyz,
    a.scripts,
    a.binaries,
    a.datas,
    [],
    name="BoatCompanion",
    console=True,  # the window shows the address and log file; closing it stops the app
    upx=False,
)
