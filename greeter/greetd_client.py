"""greetd IPC protocol client + safe demo authenticator and logind power helpers."""

from __future__ import annotations

import json
import os
import shlex
import socket
import struct
from dataclasses import dataclass

from gi.repository import Gio, GLib


@dataclass
class AuthResult:
    ok: bool
    message: str = ""


class GreetdClient:
    """Speaks the official greetd UNIX socket JSON-IPC protocol (GREETD_SOCK)."""

    def __init__(self, sock_path: str | None = None):
        self.sock_path = sock_path or os.environ.get("GREETD_SOCK", "")

    @property
    def available(self) -> bool:
        return bool(self.sock_path and os.path.exists(self.sock_path))

    @staticmethod
    def _send_recv(sock: socket.socket, payload: dict) -> dict:
        raw = json.dumps(payload).encode("utf-8")
        sock.sendall(struct.pack("=I", len(raw)) + raw)
        hdr = GreetdClient._recv_exact(sock, 4)
        (length,) = struct.unpack("=I", hdr)
        body = GreetdClient._recv_exact(sock, length)
        return json.loads(body.decode("utf-8"))

    @staticmethod
    def _recv_exact(sock: socket.socket, n: int) -> bytes:
        chunks = bytearray()
        while len(chunks) < n:
            part = sock.recv(n - len(chunks))
            if not part:
                raise EOFError("Conexão encerrada pelo greetd.")
            chunks.extend(part)
        return bytes(chunks)

    def _safe_cancel(self, sock: socket.socket | None = None) -> None:
        try:
            if sock is not None:
                self._send_recv(sock, {"type": "cancel_session"})
            elif self.available:
                with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as s:
                    s.settimeout(4.0)
                    s.connect(self.sock_path)
                    self._send_recv(s, {"type": "cancel_session"})
        except Exception:
            pass

    def cancel(self) -> None:
        self._safe_cancel(None)

    def authenticate_and_start(
        self,
        username: str,
        password: str,
        command: str,
        *,
        session_kind: str = "wayland",
        desktop_names: str = "GNOME",
        session_id: str = "gnome",
    ) -> AuthResult:
        if not self.available:
            return AuthResult(False, "GREETD_SOCK não disponível.")
        try:
            with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as sock:
                sock.settimeout(12.0)
                sock.connect(self.sock_path)
                resp = self._send_recv(sock, {"type": "create_session", "username": username})
                while resp.get("type") == "auth_message":
                    msg_type = resp.get("auth_message_type")
                    if msg_type in ("secret", "visible"):
                        resp = self._send_recv(sock, {
                            "type": "post_auth_message_response",
                            "response": password,
                        })
                    else:
                        resp = self._send_recv(sock, {"type": "post_auth_message_response"})

                if resp.get("type") != "success":
                    self._safe_cancel(sock)
                    err = resp.get("description") or "Senha incorreta"
                    return AuthResult(False, err)

                cmd_argv = shlex.split(command) if command else ["gnome-session"]
                session_env = [
                    f"XDG_SESSION_TYPE={session_kind}",
                    f"XDG_CURRENT_DESKTOP={desktop_names or 'GNOME'}",
                    f"XDG_SESSION_DESKTOP={session_id or 'gnome'}",
                    f"DESKTOP_SESSION={session_id or 'gnome'}",
                    f"GDMSESSION={session_id or 'gnome'}",
                ]
                start = self._send_recv(sock, {
                    "type": "start_session",
                    "cmd": cmd_argv,
                    "env": session_env,
                })
                if start.get("type") == "success":
                    return AuthResult(True, "Sessão iniciada")
                self._safe_cancel(sock)
                return AuthResult(False, start.get("description") or "Falha ao iniciar sessão")
        except Exception as exc:
            self._safe_cancel(None)
            return AuthResult(False, str(exc))


class DemoAuthClient:
    """Safe offline authenticator for `bocchi-greeter --demo`."""

    available = True

    def authenticate_and_start(
        self,
        username: str,
        password: str,
        _command: str,
        **_kwargs,
    ) -> AuthResult:
        if not password or password.lower() in ("erro", "wrong", "err", "fail"):
            return AuthResult(False, "Senha incorreta — tente novamente")
        return AuthResult(True, f"Bem-vindo, {username}!")

    def cancel(self) -> None:
        pass


def trigger_power_action(action: str, demo: bool = True) -> tuple[bool, str]:
    """Triggers Suspend/Reboot/PowerOff via systemd-logind (simulated in demo mode)."""
    labels = {
        "suspend": ("Suspender", "Suspend"),
        "reboot": ("Reiniciar", "Reboot"),
        "poweroff": ("Desligar", "PowerOff"),
    }
    if action not in labels:
        return False, "Ação desconhecida"
    pt_label, dbus_method = labels[action]
    if demo:
        return True, f"{pt_label} simulado (modo demo)"

    try:
        bus = Gio.bus_get_sync(Gio.BusType.SYSTEM, None)
        bus.call_sync(
            "org.freedesktop.login1",
            "/org/freedesktop/login1",
            "org.freedesktop.login1.Manager",
            dbus_method,
            GLib.Variant("(b)", (True,)),
            None,
            Gio.DBusCallFlags.NONE,
            3000,
            None,
        )
        return True, f"{pt_label}..."
    except Exception as exc:
        return False, f"Erro ao {pt_label.lower()}: {exc}"
