"""Sync active user wallpaper, live Wallpaper Engine scene, OKLCH palette, style, weather, and avatar
into a world-readable directory (/var/lib/bocchi-greeter) so greetd's `greeter` user can render
Bocchi Halo without ever opening permissions on the user's private $HOME (0700).
"""

from __future__ import annotations

import argparse
import json
import os
import pwd
import re
import shutil
import subprocess
import time
from pathlib import Path

SYSTEM_STATE_DIR = Path("/var/lib/bocchi-greeter")
STEAM_WORKSHOP_DIR = Path(".local/share/Steam/steamapps/workshop/content/431960")
STEAM_WE_ASSETS_DIR = Path(".local/share/Steam/steamapps/common/wallpaper_engine/assets")


def _chmod_tree_readable(path: Path) -> None:
    if path.is_file():
        try:
            os.chmod(path, 0o644)
        except OSError:
            pass
        return
    for root, dirs, files in os.walk(path):
        try:
            os.chmod(root, 0o755)
        except OSError:
            pass
        for d in dirs:
            try:
                os.chmod(os.path.join(root, d), 0o755)
            except OSError:
                pass
        for f in files:
            try:
                os.chmod(os.path.join(root, f), 0o644)
            except OSError:
                pass


def _copy_file_atomic(src: Path, dst: Path) -> bool:
    if not src.is_file():
        return False
    tmp = dst.with_suffix(dst.suffix + ".tmp")
    shutil.copy2(src, tmp)
    os.chmod(tmp, 0o644)
    os.replace(tmp, dst)
    return True


def _reflink_copy_dir(src: Path, dst: Path) -> bool:
    """Fast copy using Btrfs/XFS CoW reflink when available (zero extra disk space on same FS)."""
    if not src.is_dir():
        return False
    tmp = dst.parent / f".{dst.name}.tmp-{os.getpid()}"
    if tmp.exists():
        shutil.rmtree(tmp, ignore_errors=True)
    res = subprocess.run(
        ["cp", "-a", "--reflink=auto", str(src), str(tmp)],
        capture_output=True,
    )
    if res.returncode != 0:
        shutil.rmtree(tmp, ignore_errors=True)
        shutil.copytree(src, tmp, dirs_exist_ok=True)
    _chmod_tree_readable(tmp)
    if dst.exists():
        shutil.rmtree(dst, ignore_errors=True)
    os.replace(tmp, dst)
    return True


def _detect_active_workshop_id(home: Path, image_path: str | None) -> str | None:
    # 1. Active wallpaper frame name from seeds.json: workshop-<id>-...
    if image_path:
        m = re.search(r"workshop-(\d+)-", Path(image_path).name)
        if m:
            return m.group(1)

    # 2. Fallback: only use wwe/config.json if wallpaper isn't a different static file
    if not image_path:
        wwe_cfg = home / ".config/wwe/config.json"
        if wwe_cfg.is_file():
            try:
                data = json.loads(wwe_cfg.read_text(encoding="utf-8"))
                wid = str(data.get("wallpaper") or "").strip()
                if wid.isdigit():
                    return wid
            except Exception:
                pass
    return None


def sync_greeter_state(target_dir: Path = SYSTEM_STATE_DIR, force_assets: bool = False) -> dict:
    home = Path.home()
    username = os.environ.get("USER") or pwd.getpwuid(os.getuid()).pw_name
    try:
        pw = pwd.getpwnam(username)
        gecos = (pw.pw_gecos or "").split(",")[0].strip()
        display_name = gecos or username.capitalize()
    except KeyError:
        display_name = username.capitalize()

    target_dir.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(target_dir, 0o755)
    except OSError:
        pass

    # 1. Palette CSS, style.json, weather.json
    _copy_file_atomic(
        home / ".local/state/wallpaper-carousel-palette/current/palette.css",
        target_dir / "palette.css",
    )
    _copy_file_atomic(
        home / ".config/wallpaper-carousel/style.json",
        target_dir / "style.json",
    )
    _copy_file_atomic(
        home / ".cache/bocchi-island/weather.json",
        target_dir / "weather.json",
    )

    # 2. Avatar
    for av_cand in (
        Path(f"/var/lib/AccountsService/icons/{username}"),
        home / ".face",
        home / ".face.icon",
    ):
        if av_cand.is_file():
            _copy_file_atomic(av_cand, target_dir / "avatar.img")
            break

    # 3. Active static wallpaper / high-res frame
    seeds_path = home / ".local/state/wallpaper-carousel-palette/current/seeds.json"
    active_image: str | None = None
    if seeds_path.is_file():
        try:
            seeds = json.loads(seeds_path.read_text(encoding="utf-8"))
            active_image = seeds.get("image")
        except Exception:
            active_image = None

    wallpaper_synced = ""
    if active_image and Path(active_image).is_file():
        if _copy_file_atomic(Path(active_image), target_dir / "wallpaper.png"):
            wallpaper_synced = str(target_dir / "wallpaper.png")
    elif Path("/var/lib/wallpaper-carousel/images/current.png").is_file():
        if _copy_file_atomic(
            Path("/var/lib/wallpaper-carousel/images/current.png"),
            target_dir / "wallpaper.png",
        ):
            wallpaper_synced = str(target_dir / "wallpaper.png")

    # 4. Live Wallpaper Engine assets + active Workshop scene (Btrfs reflink = 0 extra space!)
    workshop_id = _detect_active_workshop_id(home, active_image)
    scene_dir_out = ""
    assets_dir_out = ""

    steam_assets = home / STEAM_WE_ASSETS_DIR
    dst_assets = target_dir / "assets"
    if steam_assets.is_dir():
        if force_assets or not (dst_assets / "effects").is_dir():
            _reflink_copy_dir(steam_assets, dst_assets)
        if dst_assets.is_dir():
            assets_dir_out = str(dst_assets)

    if workshop_id:
        src_scene = home / STEAM_WORKSHOP_DIR / workshop_id
        scenes_root = target_dir / "scenes"
        scenes_root.mkdir(parents=True, exist_ok=True)
        try:
            os.chmod(scenes_root, 0o755)
        except OSError:
            pass
        if src_scene.is_dir():
            dst_scene = scenes_root / workshop_id
            marker = dst_scene / ".synced-mtime"
            src_mtime = str(int(src_scene.stat().st_mtime))
            if not (dst_scene.is_dir() and marker.is_file() and marker.read_text().strip() == src_mtime):
                _reflink_copy_dir(src_scene, dst_scene)
                marker.write_text(src_mtime, encoding="utf-8")
                os.chmod(marker, 0o644)
            scene_dir_out = str(dst_scene)
            # Prune stale workshop scenes so /var/lib/bocchi-greeter stays clean
            for child in scenes_root.iterdir():
                if child.is_dir() and child.name != workshop_id and not child.name.startswith("."):
                    shutil.rmtree(child, ignore_errors=True)

    state_payload = {
        "username": username,
        "display_name": display_name,
        "wallpaper_image": wallpaper_synced,
        "workshop_id": workshop_id or "",
        "scene_dir": scene_dir_out,
        "assets_dir": assets_dir_out,
        "fps": 60,
        "scaling": "fill",
        "updated_at": int(time.time()),
    }
    tmp_state = target_dir / "state.json.tmp"
    tmp_state.write_text(json.dumps(state_payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    os.chmod(tmp_state, 0o644)
    os.replace(tmp_state, target_dir / "state.json")
    return state_payload


def main() -> int:
    parser = argparse.ArgumentParser(description="Sync Bocchi Greeter state to /var/lib/bocchi-greeter")
    parser.add_argument("--target", default=str(SYSTEM_STATE_DIR), help="Target state directory")
    parser.add_argument("--force-assets", action="store_true", help="Force re-sync of Wallpaper Engine assets")
    args = parser.parse_args()
    res = sync_greeter_state(Path(args.target), force_assets=args.force_assets)
    print(json.dumps(res, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
