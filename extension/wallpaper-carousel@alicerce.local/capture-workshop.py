"""Prepare a still from a Workshop project for the desktop, palette and GDM."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import runpy
import signal
import struct
import subprocess
import sys
from tempfile import TemporaryDirectory
import time

import gi
gi.require_version("GdkPixbuf", "2.0")
from gi.repository import GdkPixbuf, Gio, GLib

PNG_HEADER = b"\x89PNG\r\n\x1a\n"
PNG_TRAILER = b"\x00\x00\x00\x00IEND\xaeB`\x82"
JPEG_HEADER = b"\xff\xd8"
JPEG_TRAILER = b"\xff\xd9"
MAX_CACHED_FRAMES = 36


def complete_image_file(path):
    try:
        size = path.stat().st_size
        if size < 24:
            return False
        with path.open("rb") as stream:
            head = stream.read(8)
            stream.seek(-12, os.SEEK_END)
            tail = stream.read(12)
    except OSError:
        return False
    if head == PNG_HEADER:
        return tail == PNG_TRAILER
    if head.startswith(JPEG_HEADER):
        return tail.endswith(JPEG_TRAILER)
    return False


def load_complete_image(path):
    if not complete_image_file(path):
        return None
    try:
        return GdkPixbuf.Pixbuf.new_from_file(str(path))
    except GLib.Error:
        return None


def render_scene(work, target, item, properties, scaling, width, height, assets):
    env = os.environ.copy()
    for key in ("WAYLAND_DISPLAY", "WAYLAND_SOCKET", "DISPLAY"):
        env.pop(key, None)
    env.update(XDG_SESSION_TYPE="x11", XDG_RUNTIME_DIR=str(work))
    args = [
        "/usr/bin/xvfb-run", "--auto-servernum", "--server-args",
        f"-screen 0 {width}x{height}x24 -nolisten tcp",
        "/usr/bin/linux-wallpaperengine", "--window", f"0x0x{width}x{height}",
        "--scaling", scaling, "--silent", "--no-audio-processing", "--no-fullscreen-pause",
        "--disable-mouse", "--disable-parallax", "--fps", "30",
        "--screenshot", str(target), "--screenshot-delay", "25",
    ]
    if assets:
        args.extend(["--assets-dir", str(assets)])
    for key, value in properties.items():
        args.extend(["--set-property", f"{key}={value}"])
    args.append(str(item["path"]))

    with (work / "renderer.log").open("wb") as log:
        process = subprocess.Popen(args, env=env, start_new_session=True, stdout=log, stderr=log)
        try:
            deadline = time.monotonic() + 25
            while time.monotonic() < deadline:
                if load_complete_image(target) is not None:
                    return True
                if process.poll() is not None:
                    return load_complete_image(target) is not None
                time.sleep(0.15)
            return False
        finally:
            try:
                os.killpg(process.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            try:
                process.wait(timeout=3)
            except subprocess.TimeoutExpired:
                try:
                    os.killpg(process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                process.wait()


def target_dimensions(engine):
    # Use the actual mode in pixels. Logical geometry times fractional scale
    # can round to a different size, and mirrored outputs still share one window.
    try:
        bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
        _, monitors, logical, _ = bus.call_sync(
            "org.gnome.Mutter.DisplayConfig", "/org/gnome/Mutter/DisplayConfig",
            "org.gnome.Mutter.DisplayConfig", "GetCurrentState",
            None, None, Gio.DBusCallFlags.NONE, 750, None,
        ).unpack()
        _, _, _, transform, _, connectors, _ = next(m for m in logical if m[4])
        _, modes, _ = next(m for m in monitors if m[0] == connectors[0])
        _, width, height, *_ = next(mode for mode in modes if mode[-1].get("is-current"))
        return (height, width) if transform in (1, 3, 5, 7) else (width, height)
    except (GLib.Error, StopIteration, IndexError):
        monitors = engine["gnome_monitors"]()
        if monitors:
            monitor = monitors[0]
            return tuple(round(monitor[axis] * monitor["scale"]) for axis in ("width", "height"))
        return 1920, 1080


def cache_valid(path, width, height):
    if not complete_image_file(path):
        return False
    try:
        with path.open("rb") as stream:
            header = stream.read(24)
        return header[:8] == PNG_HEADER and header[16:] == struct.pack(">II", width, height)
    except OSError:
        return False


def prune_frames(frames):
    background = Gio.Settings.new("org.gnome.desktop.background")
    candidates = []
    for path in frames.glob("workshop-*.png"):
        try:
            candidates.append((path.stat().st_mtime, path))
        except FileNotFoundError:
            continue
    # Keep recently prepared frames through the settings change and GDM handoff.
    cutoff = time.time() - 120
    for mtime, path in sorted(candidates, reverse=True)[MAX_CACHED_FRAMES:]:
        if mtime >= cutoff:
            continue
        used = {Gio.File.new_for_uri(background.get_string(key)).get_path()
                for key in ("picture-uri", "picture-uri-dark")}
        try:
            if str(path) not in used and path.stat().st_mtime < cutoff:
                path.unlink()
        except FileNotFoundError:
            continue


def prepare(identifier):
    if not identifier.isascii() or not identifier.isdecimal():
        raise ValueError("Identificador inválido do Workshop.")
    engine = runpy.run_path(str(Path.home() / ".local/bin/wwe"))
    config = engine["load_config"]()
    item = engine["resolve_wallpaper"](identifier)
    if item["type"] not in ("scene", "web", "video"):
        raise ValueError("Tipo de wallpaper não suportado.")
    matches = config.get("source") == "manual" and config.get("wallpaper") == identifier
    properties = dict(config["properties"]) if matches else {}
    scaling = config.get("scaling", "fill")
    width, height = target_dimensions(engine)

    frames = Path(GLib.get_user_data_dir()) / "wallpaper-carousel" / "frames"
    frames.mkdir(mode=0o700, parents=True, exist_ok=True)
    prune_frames(frames)
    details = {
        "keepProperties": matches,
        "type": item["type"],
        "width": width,
        "height": height,
        "scaling": scaling,
        "project": str(item["path"]),
        "propertyArgs": sorted(f"{key}={value}" for key, value in properties.items()),
        "previous": {key: config[key] for key in ("animated", "source", "wallpaper", "properties")},
    }
    if item["type"] == "scene":
        state = {
            "id": identifier, "size": [width, height], "scaling": scaling,
            "properties": properties, "project": details["project"],
            "mtime": (item["path"] / "project.json").stat().st_mtime_ns,
            "extraArgs": config.get("extra_args"), "engine": config.get("engine"),
        }
        digest = hashlib.sha256(json.dumps(state, sort_keys=True).encode()).hexdigest()
        ready = frames / f"workshop-{identifier}-{width}x{height}-{digest}.png"
        details["cachePath"] = str(ready)
        if cache_valid(ready, width, height):
            try:
                os.utime(ready, None)
                details.update(path=str(ready), preview=False, cached=True)
            except FileNotFoundError:
                pass
    return engine, item, properties, frames, details


def capture(identifier, probe=False, skip_cache=False):
    engine, item, properties, frames, details = prepare(identifier)
    if probe or ("path" in details and not skip_cache):
        print(json.dumps(details))
        return
    capture_tools = runpy.run_path("/usr/local/libexec/wwe-gdm-capture")
    width, height = details["width"], details["height"]

    with TemporaryDirectory(prefix=".capture-", dir=frames) as directory:
        stage = Path(directory)
        if item["type"] == "web":
            rendered = stage / "rendered.png"
            success = False  # The installed CEF renderer cannot start these projects.
        elif item["type"] == "video":
            rendered = stage / "rendered.jpg"
            success = capture_tools["render_video"](item["video"], rendered)
        else:
            rendered = stage / "rendered.png"
            success = render_scene(
                stage, rendered, item, properties, details["scaling"],
                width, height, engine["assets_dir"](),
            )
        frame = load_complete_image(rendered) if success else None
        used_preview = frame is None
        if used_preview and item.get("preview"):
            frame = capture_tools["load_image"](Path(item["preview"]))
        if frame is None:
            raise ValueError("O motor não gerou um quadro e o Workshop não tem uma prévia válida.")

        w, h = frame.get_width(), frame.get_height()
        exact_scene = item["type"] == "scene" and not used_preview and (w, h) == (width, height)
        scale = 1 if exact_scene else min(1, 3840 / w, 2160 / h)
        if scale < 1:
            frame = frame.scale_simple(round(w * scale), round(h * scale),
                                       GdkPixbuf.InterpType.BILINEAR)
        encoded = stage / "frame.png"
        frame.savev(str(encoded), "png", ["compression"], ["3"])
        os.chmod(encoded, 0o600)
        ready = frames / f"workshop-{identifier}-{time.time_ns()}.png"
        if exact_scene and not skip_cache:
            ready = Path(details["cachePath"])
            try:
                os.link(encoded, ready)
            except FileExistsError:
                if not cache_valid(ready, width, height):
                    encoded.replace(ready)
        else:
            encoded.replace(ready)

    print(json.dumps({"path": str(ready), "preview": used_preview,
                      "keepProperties": details["keepProperties"]}))


def interrupt(_signum, _frame):
    raise InterruptedError("Captura cancelada.")


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, interrupt)
    parser = argparse.ArgumentParser()
    parser.add_argument("identifier")
    parser.add_argument("--probe", action="store_true")
    parser.add_argument("--skip-cache", action="store_true")
    args = parser.parse_args()
    try:
        capture(args.identifier, args.probe, args.skip_cache)
    except (OSError, ValueError, GLib.Error) as error:
        print(error, file=sys.stderr)
        sys.exit(1)
