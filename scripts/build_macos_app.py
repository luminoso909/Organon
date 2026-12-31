"""Build a lightweight native macOS Organon.app bundle with the angular Omega icon."""

from __future__ import annotations

import argparse
import os
import plistlib
import shutil
import stat
import struct
from pathlib import Path

import pymupdf

REPO_ROOT = Path(__file__).resolve().parent.parent
DIST_APP = REPO_ROOT / "dist" / "Organon.app"
PREBUILT_ICNS = REPO_ROOT / "scripts" / "assets" / "organon-icon.icns"


def _render_icon_png_bytes(size: int) -> bytes:
    """Render a crisp anti-aliased RGBA PNG of the faceted angular Omega icon."""
    doc = pymupdf.open()
    page = doc.new_page(width=size, height=size)
    shape = page.new_shape()

    # Apple HIG macOS icon safe canvas inset (~10% padding) + rounded squircle card
    inset = size * 0.095
    card = pymupdf.Rect(inset, inset, size - inset, size - inset)
    radius_ratio = 0.225

    # Subtle ambient shadow behind the card
    shadow_rect = pymupdf.Rect(card.x0, card.y0 + size * 0.016, card.x1, card.y1 + size * 0.016)
    shape.draw_rect(shadow_rect, radius=radius_ratio)
    shape.finish(
        color=None,
        fill=(0.08, 0.09, 0.12),
        fill_opacity=0.14,
    )

    # Clean architectural off-white squircle tile with crisp subtle border
    shape.draw_rect(card, radius=radius_ratio)
    shape.finish(
        color=(0.82, 0.84, 0.87),
        fill=(0.98, 0.982, 0.988),
        width=max(1.0, size * 0.012),
    )

    # Faceted angular Omega matching LeftSidebar.tsx (viewBox 0..24)
    # Path: M3.6 19.2 H9.1 V17 L5.3 13.7 V8.6 L9 4.8 H15 L18.7 8.6 V13.7 L14.9 17 V19.2 H20.4
    raw_pts = [
        (3.6, 19.2),
        (9.1, 19.2),
        (9.1, 17.0),
        (5.3, 13.7),
        (5.3, 8.6),
        (9.0, 4.8),
        (15.0, 4.8),
        (18.7, 8.6),
        (18.7, 13.7),
        (14.9, 17.0),
        (14.9, 19.2),
        (20.4, 19.2),
    ]
    scale = (card.width * 0.68) / 24.0
    ox = card.x0 + (card.width - 24.0 * scale) / 2.0
    oy = card.y0 + (card.height - 24.0 * scale) / 2.0
    pts = [pymupdf.Point(ox + x * scale, oy + y * scale) for x, y in raw_pts]

    shape.draw_polyline(pts)
    shape.finish(
        color=(0.10, 0.11, 0.14),
        fill=None,
        width=max(1.3, 2.65 * scale),
        lineCap=2,  # projecting square cap
        lineJoin=0,  # sharp miter join
        closePath=False,
    )
    shape.commit()

    pix = page.get_pixmap(alpha=True)
    png_bytes = pix.tobytes("png")
    doc.close()
    return png_bytes


def _build_icns(dest_icns: Path) -> None:
    """Copy the curated Organon ICNS asset if present, otherwise render vector fallback."""
    dest_icns.parent.mkdir(parents=True, exist_ok=True)
    if PREBUILT_ICNS.is_file():
        shutil.copy2(PREBUILT_ICNS, dest_icns)
        return
    # Standard macOS PNG-based ICNS OSTypes (supported on macOS 10.7 through macOS 15+)
    entries: list[tuple[bytes, int]] = [
        (b"icp4", 16),
        (b"icp5", 32),
        (b"icp6", 64),
        (b"ic07", 128),
        (b"ic08", 256),
        (b"ic09", 512),
        (b"ic10", 1024),
        (b"ic11", 32),   # 16x16@2x
        (b"ic12", 64),   # 32x32@2x
        (b"ic13", 256),  # 128x128@2x
        (b"ic14", 512),  # 256x256@2x
    ]
    png_cache: dict[int, bytes] = {}
    body = bytearray()
    for ostype, px in entries:
        if px not in png_cache:
            png_cache[px] = _render_icon_png_bytes(px)
        data = png_cache[px]
        body.extend(struct.pack(">4sI", ostype, len(data) + 8))
        body.extend(data)

    header = struct.pack(">4sI", b"icns", len(body) + 8)
    dest_icns.parent.mkdir(parents=True, exist_ok=True)
    dest_icns.write_bytes(header + body)


def build_app(target_app: Path) -> Path:
    venv_bin = REPO_ROOT / ".venv" / "bin" / "organon-desktop"
    if not venv_bin.is_file():
        raise SystemExit(
            f"未找到 {venv_bin}，请先运行：uv sync --extra desktop"
        )

    if target_app.exists():
        shutil.rmtree(target_app)

    contents = target_app / "Contents"
    macos_dir = contents / "MacOS"
    resources_dir = contents / "Resources"
    macos_dir.mkdir(parents=True, exist_ok=True)
    resources_dir.mkdir(parents=True, exist_ok=True)

    _build_icns(resources_dir / "AppIcon.icns")

    plist_data = {
        "CFBundleDevelopmentRegion": "zh_CN",
        "CFBundleDisplayName": "Organon",
        "CFBundleExecutable": "Organon",
        "CFBundleIconFile": "AppIcon",
        "CFBundleIdentifier": "io.organon.desktop",
        "CFBundleInfoDictionaryVersion": "6.0",
        "CFBundleName": "Organon",
        "CFBundlePackageType": "APPL",
        "CFBundleShortVersionString": "1.1.0",
        "CFBundleVersion": "1.1.0",
        "LSMinimumSystemVersion": "13.0",
        "NSHighResolutionCapable": True,
        "NSAppTransportSecurity": {
            "NSAllowsLocalNetworking": True,
        },
    }
    with (contents / "Info.plist").open("wb") as fh:
        plistlib.dump(plist_data, fh)

    launcher_script = f"""#!/bin/zsh
set -euo pipefail
LOG_FILE="$HOME/Library/Logs/Organon.log"
mkdir -p "$(dirname "$LOG_FILE")"
cd "{REPO_ROOT}"
exec "{venv_bin}" >>"$LOG_FILE" 2>&1
"""
    exe_path = macos_dir / "Organon"
    exe_path.write_text(launcher_script, encoding="utf-8")
    exe_path.chmod(exe_path.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
    return target_app


def main() -> None:
    parser = argparse.ArgumentParser(description="Build macOS Organon.app launcher bundle.")
    parser.add_argument(
        "--install",
        action="store_true",
        help="Install Organon.app directly into /Applications/Organon.app",
    )
    args = parser.parse_args()

    built = build_app(DIST_APP)
    print(f"Built: {built}")

    if args.install:
        dest = Path("/Applications/Organon.app")
        if dest.exists():
            shutil.rmtree(dest)
        shutil.copytree(built, dest)
        # Touch bundle to refresh Finder icon cache
        os.utime(dest, None)
        print(f"Installed: {dest}")


if __name__ == "__main__":
    main()
