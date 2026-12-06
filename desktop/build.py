"""Build the desktop executable:  ..\backend\.venv\Scripts\python build.py

1. builds the frontend (npm run build -> frontend/dist), unless --skip-frontend;
2. runs PyInstaller with BoatCompanion.spec -> desktop/dist/BoatCompanion.exe.
"""

import shutil
import subprocess
import sys
from pathlib import Path

import PyInstaller.__main__

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent


def main() -> int:
    if "--skip-frontend" not in sys.argv:
        npm = shutil.which("npm")
        if npm is None:
            print("npm not found: install Node.js, or build the frontend yourself and pass --skip-frontend")
            return 1
        subprocess.run([npm, "run", "build"], cwd=ROOT / "frontend", check=True)
    if not (ROOT / "frontend" / "dist" / "index.html").is_file():
        print("frontend/dist is missing: build the frontend first")
        return 1
    PyInstaller.__main__.run([str(HERE / "BoatCompanion.spec"), "--noconfirm", "--clean",
                              "--distpath", str(HERE / "dist"), "--workpath", str(HERE / "build")])
    print(f"\nDone: {HERE / 'dist' / 'BoatCompanion.exe'}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
