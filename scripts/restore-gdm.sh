#!/usr/bin/env bash
# ==============================================================================
# Bocchi Greeter — Backup & Rollback instantâneo para GDM
# Uso:
#   ~/restore-gdm.sh --status   # mostra qual display manager está ativo
#   sudo ~/restore-gdm.sh       # volta para o GDM (efeito no próximo boot)
#   sudo ~/restore-gdm.sh --now # volta para o GDM IMEDIATAMENTE (útil num TTY Ctrl+Alt+F3)
# ==============================================================================
set -euo pipefail

BACKUP_DIR="/var/lib/bocchi-greeter/gdm-backup"
MODE="reboot"

case "${1:-}" in
  --status)
    echo "=== Display Manager Atual ==="
    echo "symlink: $(readlink -f /etc/systemd/system/display-manager.service 2>/dev/null || echo 'nenhum')"
    echo "gdm.service:    $(systemctl is-enabled gdm.service 2>&1 | head -n1)"
    echo "greetd.service: $(systemctl is-enabled greetd.service 2>&1 | head -n1)"
    if [[ -d "$BACKUP_DIR" ]]; then
      echo "backup salvo em: $BACKUP_DIR"
      ls -la "$BACKUP_DIR"
    fi
    exit 0
    ;;
  --now)
    MODE="now"
    ;;
  ""|--restore)
    MODE="reboot"
    ;;
  -h|--help)
    sed -n '2,8p' "$0"
    exit 0
    ;;
  *)
    echo "Opção desconhecida: $1 (use --status, --now ou sem argumentos)" >&2
    exit 1
    ;;
esac

if [[ "${EUID:-$(id -u)}" -ne 0 ]]; then
  echo "Execute com sudo: sudo $0 ${1:-}" >&2
  exit 1
fi

echo "==> Desabilitando greetd e restaurando GDM..."
systemctl disable greetd.service 2>/dev/null || true

if [[ -f /etc/greetd/config.toml ]]; then
  mv -f /etc/greetd/config.toml /etc/greetd/config.toml.disabled-by-restore
fi

if [[ -f "$BACKUP_DIR/pam-greetd.orig" ]]; then
  cp -a "$BACKUP_DIR/pam-greetd.orig" /etc/pam.d/greetd
fi

systemctl enable -f gdm.service

echo "✓ GDM restaurado!"
echo "  display-manager.service -> $(readlink -f /etc/systemd/system/display-manager.service)"
echo "  gdm.service:    $(systemctl is-enabled gdm.service 2>/dev/null || echo 'unknown')"
echo "  greetd.service: $(systemctl is-enabled greetd.service 2>/dev/null || echo 'disabled')"

if [[ "$MODE" == "now" ]]; then
  echo "==> Parando greetd e iniciando gdm agora..."
  systemctl stop greetd.service 2>/dev/null || true
  systemctl start gdm.service
else
  echo "  Reinicie o PC (ou rode 'sudo $0 --now' de um TTY) para voltar ao GDM."
fi
