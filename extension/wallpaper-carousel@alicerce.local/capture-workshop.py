"""Prepare a still from a Workshop project for the desktop, palette and GDM."""

import json
import os
from pathlib import Path
import runpy
import signal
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


def capture(identifier):
    if not identifier.isascii() or not identifier.isdecimal():
        raise ValueError("Identificador inválido do Workshop.")
    engine = runpy.run_path(str(Path.home() / ".local/bin/wwe"))
    capture_tools = runpy.run_path("/usr/local/libexec/wwe-gdm-capture")
    config = engine["load_config"]()
    item = engine["resolve_wallpaper"](identifier)
    if item["type"] not in ("scene", "web", "video"):
        raise ValueError("Tipo de wallpaper não suportado.")
    matches = config.get("source") == "manual" and config.get("wallpaper") == identifier
    properties = dict(config["properties"]) if matches else {}
    monitors = engine["gnome_monitors"]()
    if monitors:
        display = monitors[0]
        width = min(round(display["width"] * display["scale"]), 3840)
        height = min(round(display["height"] * display["scale"]), 2160)
    else:
        width, height = 1920, 1080

    frames = Path(GLib.get_user_data_dir()) / "wallpaper-carousel" / "frames"
    frames.mkdir(mode=0o700, parents=True, exist_ok=True)
    background = Gio.Settings.new("org.gnome.desktop.background")
    used = {background.get_string(key) for key in ("picture-uri", "picture-uri-dark")}
    # Unique filename per capture avoids Meta.BackgroundImageCache serving a stale
    # previous wallpaper texture when switching between Workshop items.
    ready = frames / f"workshop-{identifier}-{time.time_ns() // 1_000_000}.png"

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
                stage, rendered, item, properties, config.get("scaling", "fill"),
                width, height, engine["assets_dir"](),
            )
        frame = load_complete_image(rendered) if success else None
        used_preview = frame is None
        if used_preview and item.get("preview"):
            frame = capture_tools["load_image"](Path(item["preview"]))
        if frame is None:
            raise ValueError("O motor não gerou um quadro e o Workshop não tem uma prévia válida.")

        w, h = frame.get_width(), frame.get_height()
        scale = min(1, 3840 / w, 2160 / h)
        if scale < 1:
            frame = frame.scale_simple(round(w * scale), round(h * scale),
                                       GdkPixbuf.InterpType.BILINEAR)
        encoded = stage / "frame.png"
        frame.savev(str(encoded), "png", ["compression"], ["3"])
        os.chmod(encoded, 0o600)
        encoded.replace(ready)

    for stale in frames.glob("workshop-*.png"):
        if stale != ready and stale.as_uri() not in used:
            try:
                stale.unlink()
            except OSError:
                pass

    print(json.dumps({"path": str(ready), "preview": used_preview, "keepProperties": matches}))


def interrupt(_signum, _frame):
    raise InterruptedError("Captura cancelada.")


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, interrupt)
    try:
        capture(sys.argv[1])
    except (OSError, ValueError, GLib.Error) as error:
        print(error, file=sys.stderr)
        sys.exit(1)
