"""Build self-contained standalone desktop packages for macOS (.app) and Windows (.exe).

The generated artifacts bundle Python, FastAPI, pywebview, sqlite-vec, PyMuPDF, and the
compiled frontend static assets so end users can download, unzip, and launch Organon
directly without cloning the repository or installing Python/Node.
"""

from __future__ import annotations

import argparse
import os
import platform
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
DIST_DIR = REPO_ROOT / "dist"
BUILD_DIR = REPO_ROOT / "build" / "pyinstaller"
STATIC_DIR = REPO_ROOT / "backend" / "organon" / "static"
DESKTOP_ENTRY = REPO_ROOT / "backend" / "organon" / "desktop.py"
MAC_ICNS = REPO_ROOT / "scripts" / "assets" / "organon-icon.icns"
APP_VERSION = "1.1.1"


def _ensure_frontend_built() -> None:
    if (STATIC_DIR / "index.html").is_file():
        return
    raise SystemExit(
        f"未找到前端构建产物 {STATIC_DIR / 'index.html'}，请先运行：npm --prefix frontend run build"
    )


def _prepare_windows_ico(out_ico: Path) -> Path | None:
    """Convert the Organon ICNS asset (or rendered PNG fallback) into a Windows .ico file."""
    try:
        from PIL import Image
    except ImportError:
        return None
    out_ico.parent.mkdir(parents=True, exist_ok=True)
    if MAC_ICNS.is_file():
        try:
            img = Image.open(MAC_ICNS)
            img.save(
                out_ico,
                format="ICO",
                sizes=[(16, 16), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)],
            )
            return out_ico
        except Exception:
            pass
    return None


def _run_pyinstaller(version: str) -> Path:
    _ensure_frontend_built()
    BUILD_DIR.mkdir(parents=True, exist_ok=True)
    DIST_DIR.mkdir(parents=True, exist_ok=True)

    is_mac = sys.platform == "darwin"
    is_win = sys.platform == "win32"

    # Clean previous bundle output so stale files never linger
    for stale in (DIST_DIR / "Organon.app", DIST_DIR / "Organon"):
        if stale.exists():
            shutil.rmtree(stale)

    sep = ";" if is_win else ":"
    cmd: list[str] = [
        sys.executable,
        "-m",
        "PyInstaller",
        "--noconfirm",
        "--clean",
        "--windowed",
        "--onedir",
        "--name",
        "Organon",
        "--distpath",
        str(DIST_DIR),
        "--workpath",
        str(BUILD_DIR),
        "--specpath",
        str(BUILD_DIR),
        "--paths",
        str(REPO_ROOT / "backend"),
        "--add-data",
        f"{STATIC_DIR}{sep}organon/static",
        "--collect-all",
        "sqlite_vec",
        "--collect-all",
        "webview",
        "--collect-submodules",
        "uvicorn",
        "--collect-submodules",
        "organon",
        "--hidden-import",
        "aiosqlite",
        "--hidden-import",
        "watchfiles",
        "--hidden-import",
        "multipart",
        "--hidden-import",
        "python_multipart",
        "--hidden-import",
        "mobi",
    ]

    if is_mac:
        cmd.extend(["--osx-bundle-identifier", "io.organon.desktop"])
        if MAC_ICNS.is_file():
            cmd.extend(["--icon", str(MAC_ICNS)])
    elif is_win:
        cmd.extend(
            [
                "--collect-all",
                "pythonnet",
                "--collect-all",
                "clr_loader",
                "--hidden-import",
                "clr",
                "--hidden-import",
                "pythonnet",
                "--hidden-import",
                "clr_loader",
                "--hidden-import",
                "webview.platforms.winforms",
                "--hidden-import",
                "webview.platforms.edgechromium",
            ]
        )
        ico = _prepare_windows_ico(BUILD_DIR / "organon-icon.ico")
        if ico and ico.is_file():
            cmd.extend(["--icon", str(ico)])

    cmd.append(str(DESKTOP_ENTRY))

    print("Running:", " ".join(cmd))
    env = os.environ.copy()
    env["PYINSTALLER_CONFIG_DIR"] = str(BUILD_DIR / "cache")
    subprocess.run(cmd, cwd=str(REPO_ROOT), env=env, check=True)

    if is_mac:
        app_path = DIST_DIR / "Organon.app"
        if not app_path.is_dir():
            raise SystemExit(f"打包未生成预期的 {app_path}")
        _patch_macos_plist(app_path, version)
        # Remove intermediate plain folder if PyInstaller also emitted dist/Organon
        plain_dir = DIST_DIR / "Organon"
        if plain_dir.is_dir():
            shutil.rmtree(plain_dir)
        return app_path

    win_dir = DIST_DIR / "Organon"
    if not win_dir.is_dir():
        raise SystemExit(f"打包未生成预期的 {win_dir}")
    _write_windows_runtime_config(win_dir)
    return win_dir


def _write_windows_runtime_config(win_dir: Path) -> Path:
    """Write Organon.exe.config so .NET Framework allows loading bundled pythonnet DLLs."""
    config_path = win_dir / "Organon.exe.config"
    config_path.write_text(
        '<?xml version="1.0" encoding="utf-8"?>\n'
        "<configuration>\n"
        "  <runtime>\n"
        '    <loadFromRemoteSources enabled="true" />\n'
        "  </runtime>\n"
        "</configuration>\n",
        encoding="utf-8",
    )
    return config_path


def _patch_macos_plist(app_path: Path, version: str) -> None:
    import plistlib

    plist_path = app_path / "Contents" / "Info.plist"
    if not plist_path.is_file():
        return
    with plist_path.open("rb") as fh:
        data = plistlib.load(fh)
    data["CFBundleDisplayName"] = "Organon"
    data["CFBundleShortVersionString"] = version
    data["CFBundleVersion"] = version
    data["NSHighResolutionCapable"] = True
    data["NSAppTransportSecurity"] = {"NSAllowsLocalNetworking": True}
    with plist_path.open("wb") as fh:
        plistlib.dump(data, fh)


def _archive_bundle(bundle_path: Path, version: str) -> Path:
    arch = platform.machine().lower()
    if arch in {"amd64", "x86_64"}:
        arch_label = "x64"
    elif arch in {"arm64", "aarch64"}:
        arch_label = "arm64"
    else:
        arch_label = arch

    if sys.platform == "darwin":
        out_zip = DIST_DIR / f"Organon-v{version}-macOS-{arch_label}.zip"
        if out_zip.exists():
            out_zip.unlink()
        # Use ditto on macOS to preserve symlinks, extended attributes, and bundle structure
        subprocess.run(
            [
                "ditto",
                "-c",
                "-k",
                "--sequesterRsrc",
                "--keepParent",
                str(bundle_path),
                str(out_zip),
            ],
            check=True,
        )
        return out_zip

    os_label = "Windows" if sys.platform == "win32" else sys.platform
    out_zip = DIST_DIR / f"Organon-v{version}-{os_label}-{arch_label}.zip"
    if out_zip.exists():
        out_zip.unlink()
    with zipfile.ZipFile(out_zip, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for file_path in sorted(bundle_path.rglob("*")):
            if file_path.is_file():
                rel = file_path.relative_to(bundle_path.parent)
                zf.write(file_path, arcname=str(rel))
    return out_zip


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Build standalone self-contained Organon desktop package."
    )
    parser.add_argument("--version", default=APP_VERSION, help="Release version string")
    parser.add_argument(
        "--no-zip",
        action="store_true",
        help="Skip creating the distributable .zip archive",
    )
    args = parser.parse_args()

    bundle = _run_pyinstaller(args.version)
    print(f"Built standalone bundle: {bundle}")
    if not args.no_zip:
        archive = _archive_bundle(bundle, args.version)
        size_mb = archive.stat().st_size / (1024 * 1024)
        print(f"Packaged distributable archive: {archive} ({size_mb:.1f} MB)")


if __name__ == "__main__":
    main()
