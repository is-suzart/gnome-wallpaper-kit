#!/usr/bin/env bash
# ==============================================================================
# Bocchi Greeter (Bocchi Halo) — Instalador seguro de produção (greetd + labwc)
# - Faz backup completo do estado atual do GDM + garante ~/restore-gdm.sh
# - Instala greetd, gtk4-layer-shell e labwc (pacman)
# - Instala bocchi-greeter em /usr/local e sincroniza estado em /var/lib/bocchi-greeter
# - Configura /etc/pam.d/greetd com auto-unlock do gnome-keyring
# - Executa 6 verificações de pré-voo COMO usuário `greeter` ANTES de trocar o GDM!
# ==============================================================================
set -euo pipefail

if [[ "${EUID:-$(id -u)}" -ne 0 ]]; then
  echo "Execute com sudo: sudo $0" >&2
  exit 1
fi

if [[ -n "${SUDO_USER:-}" ]]; then
  TARGET_USER="$SUDO_USER"
elif [[ -n "${PKEXEC_UID:-}" ]]; then
  TARGET_USER="$(getent passwd "$PKEXEC_UID" | cut -d: -f1)"
else
  TARGET_USER="bocchi"
fi
TARGET_HOME="$(getent passwd "$TARGET_USER" | cut -d: -f6)"
if [[ -z "$TARGET_HOME" || ! -d "$TARGET_HOME" ]]; then
  echo "Erro: não foi possível localizar o diretório home do usuário '$TARGET_USER'." >&2
  exit 1
fi

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
STATE_DIR="/var/lib/bocchi-greeter"
BACKUP_DIR="$STATE_DIR/gdm-backup"
SHARE_DIR="/usr/local/share/bocchi-greeter"
LIBEXEC_DIR="/usr/local/libexec"

echo "==> 1/7 Salvando backup do GDM e garantindo $TARGET_HOME/restore-gdm.sh..."
mkdir -p "$BACKUP_DIR"
readlink -f /etc/systemd/system/display-manager.service > "$BACKUP_DIR/display-manager.target" 2>/dev/null || true
systemctl is-enabled gdm.service > "$BACKUP_DIR/gdm.enabled" 2>/dev/null || true
if [[ -f /etc/greetd/config.toml && ! -f "$BACKUP_DIR/greetd-config.toml.orig" ]]; then
  cp -a /etc/greetd/config.toml "$BACKUP_DIR/greetd-config.toml.orig"
fi
if [[ -f /etc/pam.d/greetd && ! -f "$BACKUP_DIR/pam-greetd.orig" ]]; then
  cp -a /etc/pam.d/greetd "$BACKUP_DIR/pam-greetd.orig"
fi
install -m 755 -o "$TARGET_USER" -g "$TARGET_USER" "$REPO_DIR/scripts/restore-gdm.sh" "$TARGET_HOME/restore-gdm.sh"
echo " ✓ Backup salvo em $BACKUP_DIR e script de rollback em $TARGET_HOME/restore-gdm.sh"

echo "==> 2/7 Instalando pacotes greetd, gtk4-layer-shell e labwc..."
pacman -S --needed --noconfirm greetd gtk4-layer-shell labwc

# Garante que o usuário `greeter` existe e tem acesso de GPU (video/render)
systemd-sysusers 2>/dev/null || true
if ! id greeter >/dev/null 2>&1; then
  useradd -M -G video,render -s /usr/bin/nologin greeter
else
  for grp in video render; do
    if getent group "$grp" >/dev/null 2>&1; then
      usermod -aG "$grp" greeter 2>/dev/null || true
    fi
  done
fi

echo "==> 3/7 Instalando Bocchi Greeter em /usr/local..."
install -d -m 755 "$SHARE_DIR" "$SHARE_DIR/labwc" "$LIBEXEC_DIR" /usr/local/bin
install -m 644 "$REPO_DIR/greeter/theme_state.py" "$SHARE_DIR/theme_state.py"
install -m 644 "$REPO_DIR/greeter/greetd_client.py" "$SHARE_DIR/greetd_client.py"
install -m 644 "$REPO_DIR/greeter/halo_widgets.py" "$SHARE_DIR/halo_widgets.py"
install -m 644 "$REPO_DIR/greeter/app.py" "$SHARE_DIR/app.py"
install -m 644 "$REPO_DIR/greeter/sync_state.py" "$SHARE_DIR/sync_state.py"
install -m 644 "$REPO_DIR/greeter/labwc-rc.xml" "$SHARE_DIR/labwc/rc.xml"
install -m 755 "$REPO_DIR/bin/bocchi-greeter" /usr/local/bin/bocchi-greeter
install -m 755 "$REPO_DIR/bin/bocchi-greeter-sync" /usr/local/bin/bocchi-greeter-sync
install -m 755 "$REPO_DIR/greeter/session-launcher.sh" "$LIBEXEC_DIR/bocchi-greeter-session"

echo "==> 4/7 Preparando /var/lib/bocchi-greeter e sincronizando wallpaper, cena e paleta..."
install -d -m 755 -o "$TARGET_USER" -g "$TARGET_USER" "$STATE_DIR"
runuser -u "$TARGET_USER" -- /usr/local/bin/bocchi-greeter-sync
echo " ✓ Estado sincronizado em $STATE_DIR (sem abrir permissões do /home/$TARGET_USER)"

echo "==> 5/7 Configurando PAM (/etc/pam.d/greetd) com auto-unlock do GNOME Keyring..."
cat > /etc/pam.d/greetd <<'EOF'
#%PAM-1.0

auth       include                     system-local-login
-auth      optional                    pam_gnome_keyring.so
-auth      optional                    pam_oo7.so

account    include                     system-local-login

password   include                     system-local-login
-password  optional                    pam_gnome_keyring.so use_authtok
-password  optional                    pam_oo7.so use_authtok

session    include                     system-local-login
-session   optional                    pam_gnome_keyring.so auto_start
-session   optional                    pam_oo7.so auto_start
EOF
chmod 644 /etc/pam.d/greetd

echo "==> 6/7 Configurando /etc/greetd/config.toml..."
install -d -m 755 /etc/greetd
cat > /etc/greetd/config.toml <<'EOF'
[terminal]
vt = 1

[default_session]
command = "labwc -C /usr/local/share/bocchi-greeter/labwc -S /usr/local/libexec/bocchi-greeter-session"
user = "greeter"
EOF
chmod 644 /etc/greetd/config.toml

echo "==> 7/7 Executando verificações de pré-voo COMO usuário 'greeter'..."
command -v greetd >/dev/null
command -v labwc >/dev/null
test -x "$TARGET_HOME/restore-gdm.sh"

# Testa o próprio executável /usr/local/bin/bocchi-greeter (não só import direto!)
runuser -u greeter -- env -i PATH=/usr/local/bin:/usr/bin:/bin HOME=/nonexistent USER=greeter /usr/local/bin/bocchi-greeter --help >/dev/null

runuser -u greeter -- python3 - <<'PY'
import sys
sys.path.insert(0, "/usr/local/share/bocchi-greeter")
import gi
gi.require_version("Gtk", "4.0")
gi.require_version("Adw", "1")
gi.require_version("Gtk4LayerShell", "1.0")
from gi.repository import Gtk, Adw, Gtk4LayerShell
import cairo
from theme_state import load_greeter_state

st = load_greeter_state()
assert st.username and st.username != "greeter", f"Username inválido: {st.username}"
assert st.sessions, "Nenhuma sessão Wayland/X11 encontrada"
assert st.wallpaper_path and st.wallpaper_path.is_file(), f"Wallpaper ilegível pelo greeter: {st.wallpaper_path}"
print(f" ✓ Pré-voo greeter OK: user={st.username} ({st.display_name}), avatar={st.avatar_path}, wallpaper={st.wallpaper_path.name}, accent={st.palette['accent']}, sessões={[s.name for s in st.sessions]}")
PY

echo "==> Trocando display-manager: gdm.service -> greetd.service..."
systemctl disable gdm.service
systemctl enable greetd.service

echo ""
echo "=================================================================="
echo "  ✓ Bocchi Greeter (Bocchi Halo) ativado com sucesso!"
echo "=================================================================="
echo "  • Sua sessão atual continua intacta; o novo login aparece no próximo boot."
echo "  • A cada troca de wallpaper/paleta, o greeter sincroniza automaticamente."
echo "  • Rollback garantido a qualquer hora (mesmo no TTY Ctrl+Alt+F3):"
echo "      sudo ~/restore-gdm.sh        (volta ao GDM no próximo boot)"
echo "      sudo ~/restore-gdm.sh --now  (volta ao GDM na hora)"
echo "=================================================================="
