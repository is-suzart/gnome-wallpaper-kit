#!/usr/bin/env bash
set -euo pipefail

REPO_TARBALL="https://github.com/is-suzart/gnome-wallpaper-kit/archive/refs/heads/main.tar.gz"
SCRIPT_DIR=""
if [[ -n "${BASH_SOURCE[0]:-}" && -f "${BASH_SOURCE[0]}" ]]; then
  SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
fi
ROOT="$SCRIPT_DIR"
TMP_BUNDLE=""
cleanup() {
  if [[ -n "$TMP_BUNDLE" && -d "$TMP_BUNDLE" ]]; then
    rm -rf "$TMP_BUNDLE"
  fi
}
trap cleanup EXIT

DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
CONFIG_HOME="${XDG_CONFIG_HOME:-$HOME/.config}"
BIN_HOME="$HOME/.local/bin"

EXT_UUID="wallpaper-carousel@alicerce.local"
CLIPBOARD_UUID="nandomo-clipboard@is-suzart"
ISLAND_UUID="bocchi-island@is-suzart"
AUDIO_UUID="bocchi-audio@is-suzart"
SWITCHER_UUID="bocchi-switcher@is-suzart"
OSD_UUID="bocchi-osd@is-suzart"
BT_BATTERY_UUID="bocchi-bt-battery@is-suzart"
EXT_DIR="$DATA_HOME/gnome-shell/extensions"
THEMES_DIR="$DATA_HOME/themes"
ICONS_DIR="$DATA_HOME/icons"
SYSTEMD_DIR="$CONFIG_HOME/systemd/user"
STYLE_FILE="$CONFIG_HOME/wallpaper-carousel/style.json"

# Defaults (desktop preset)
PANEL="pills"
COLORS="dual"
INTENSITY="balanced"
POLARITY="dark"
SURFACE="glass"
GTK_SIDEBAR="colorful"
WINDOW_BUTTONS="graphite"
BORDER_WIDTH="2"
INSTALL_EXTRAS="ask"
INSTALL_GDM="ask"
GDM_ONLY=false
PRESET_ARG=""
ASSUME_YES=false
NONINTERACTIVE_CONFIGURE=false
SKIP_EXTENSIONS=false
INSTALL_MODE=""
QUESTION_FD=""

# Colors for terminal output
if [[ -t 1 ]]; then
  BOLD=$'\033[1m'; DIM=$'\033[2m'; CYAN=$'\033[36m'; GREEN=$'\033[32m'; YELLOW=$'\033[33m'; RED=$'\033[31m'; RESET=$'\033[0m'
else
  BOLD=""; DIM=""; CYAN=""; GREEN=""; YELLOW=""; RED=""; RESET=""
fi

info() { printf "%s==>%s %s\n" "$CYAN$BOLD" "$RESET" "$*"; }
ok()   { printf "%s ✓%s %s\n" "$GREEN$BOLD" "$RESET" "$*"; }
warn() { printf "%s !%s %s\n" "$YELLOW$BOLD" "$RESET" "$*"; }
err()  { printf "%s ✗%s %s\n" "$RED$BOLD" "$RESET" "$*" >&2; }

usage() {
  cat <<EOF
Uso: ./install.sh [opções]

Opções:
  --install-only                           Instala o app e as extensões para configurar pelo Bocchi Tweaks
  --configure                              Instala e abre o configurador no terminal
  --preset <desktop|notebook|island|oled>  Instala e aplica um preset pronto
  --yes                                    Sem prompts interativos (usa defaults ou o preset)
  --skip-extensions                        Não baixa extensões extras do extensions.gnome.org
  --gdm                                    Instala também o complemento de wallpaper do GDM (pede sudo)
  --gdm-only                               Instala apenas o complemento do GDM e publica o wallpaper atual
  -h, --help                               Mostra esta ajuda
EOF
}

apply_preset() {
  case "$1" in
    desktop)
      PANEL="pills"; COLORS="dual"; INTENSITY="balanced"; POLARITY="dark"
      SURFACE="glass"; GTK_SIDEBAR="colorful"; WINDOW_BUTTONS="graphite"; BORDER_WIDTH="2"
      ;;
    notebook)
      PANEL="glass-bar"; COLORS="mono"; INTENSITY="balanced"; POLARITY="dark"
      SURFACE="glass"; GTK_SIDEBAR="clean"; WINDOW_BUTTONS="minimal"; BORDER_WIDTH="1"
      ;;
    island)
      PANEL="island"; COLORS="dual-pure"; INTENSITY="balanced"; POLARITY="dark"
      SURFACE="glass"; GTK_SIDEBAR="clean"; WINDOW_BUTTONS="accent"; BORDER_WIDTH="1"
      ;;
    oled)
      PANEL="ghost"; COLORS="soft"; INTENSITY="vibrant"; POLARITY="oled"
      SURFACE="oled"; GTK_SIDEBAR="clean"; WINDOW_BUTTONS="macos"; BORDER_WIDTH="1"
      ;;
    *)
      err "Preset inválido: $1 (use: desktop, notebook, island, oled)"
      exit 1
      ;;
  esac
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --install-only) INSTALL_MODE="instalar"; shift ;;
    --configure) INSTALL_MODE="cli"; shift ;;
    --preset)
      if [[ $# -lt 2 || "$2" == --* || -z "$2" ]]; then
        err "Informe um preset após --preset."
        exit 1
      fi
      PRESET_ARG="$2"; shift 2 ;;
    --yes|-y) ASSUME_YES=true; NONINTERACTIVE_CONFIGURE=true; shift ;;
    --skip-extensions) SKIP_EXTENSIONS=true; shift ;;
    --gdm) INSTALL_GDM="yes"; shift ;;
    --gdm-only) INSTALL_GDM="yes"; GDM_ONLY=true; ASSUME_YES=true; shift ;;
    -h|--help) usage; exit 0 ;;
    *) err "Argumento desconhecido: $1"; usage; exit 1 ;;
  esac
done

if [[ -n "$PRESET_ARG" ]]; then
  apply_preset "$PRESET_ARG"
fi

ask_choice() {
  local prompt="$1" default_val="$2"
  shift 2
  local options=("$@")
  printf "\n%s%s%s\n" "$BOLD" "$prompt" "$RESET" >&2
  local i=1
  for opt in "${options[@]}"; do
    local key="${opt%%|*}"
    local desc="${opt#*|}"
    local mark=""
    [[ "$key" == "$default_val" ]] && mark=" ${GREEN}(padrão)${RESET}"
    printf "  %s%d)%s %-12s %s%s%s%s\n" "$CYAN" "$i" "$RESET" "$key" "$DIM" "$desc" "$RESET" "$mark" >&2
    ((i++))
  done
  local reply=""
  read -r -u "$QUESTION_FD" -p "Escolha [Enter=$default_val]: " reply || true
  if [[ -z "$reply" ]]; then
    echo "$default_val"
    return
  fi
  if [[ "$reply" =~ ^[0-9]+$ ]] && (( reply >= 1 && reply <= ${#options[@]} )); then
    local picked="${options[$((reply - 1))]}"
    echo "${picked%%|*}"
    return
  fi
  for opt in "${options[@]}"; do
    local key="${opt%%|*}"
    if [[ "$reply" == "$key" ]]; then
      echo "$key"
      return
    fi
  done
  warn "Opção inválida; mantendo '$default_val'." >&2
  echo "$default_val"
}

run_wizard() {
  printf "\n%s╔══════════════════════════════════════════════════════╗%s\n" "$CYAN$BOLD" "$RESET"
  printf "%s║       GNOME Wallpaper Kit — Instalador Modular       ║%s\n" "$CYAN$BOLD" "$RESET"
  printf "%s╚══════════════════════════════════════════════════════╝%s\n" "$CYAN$BOLD" "$RESET"

  if [[ -z "$PRESET_ARG" ]]; then
    local mode
    mode="$(ask_choice "Como você quer configurar este setup?" "notebook" \
      "desktop|Pílulas + Dual + Vidro + Sidebar Accent (seu PC atual)" \
      "notebook|Barra Vidro + Mono Clean + Sidebar Discreta + Borda 1px" \
      "island|Ilha Flutuante + Dual Puro + Vidro + Sidebar Discreta" \
      "oled|Fantasma + Soft + OLED Profundo + Vibrante + Borda 1px" \
      "custom|Personalizar cada eixo manualmente")"
    if [[ "$mode" != "custom" ]]; then
      apply_preset "$mode"
    else
      POLARITY="$(ask_choice "1. Polaridade (claro ou escuro?)" "dark" \
        "dark|Escuro equilibrado (recomendado)" \
        "oled|Escuro profundo estilo OLED" \
        "light|Claro (tem certeza? 🕶️)")"
      if [[ "$POLARITY" == "light" ]]; then
        warn "Modo claro escolhido... separe os óculos escuros! 🕶️"
      fi

      PANEL="$(ask_choice "2. Formato do painel superior (GNOME Shell)" "pills" \
        "pills|Cápsulas individuais com contorno" \
        "island|Ilha flutuante única com cantos arredondados + blur" \
        "glass-bar|Barra contínua translúcida de ponta a ponta" \
        "ghost|Fantasma (só ícones/texto soltos; pílula só no hover)")"

      COLORS="$(ask_choice "3. Personalidade das cores no Shell" "dual" \
        "dual|Primária + secundária do wallpaper + centro amarelo #eac985" \
        "dual-pure|100% wallpaper: primária + secundária (inclusive no centro)" \
        "mono|Monocromático clean (apenas a cor principal do wallpaper)" \
        "soft|Sem contornos fortes — foco no vidro fosco e preenchimento suave" \
        "multicolor|Multicolor clássico do Graphite + accent principal dinâmico")"

      INTENSITY="$(ask_choice "4. Intensidade das cores OKLCH" "balanced" \
        "subtle|Sutil (mais próximo do Nord pastel)" \
        "balanced|Equilibrado (nítido e harmônico)" \
        "vibrant|Vibrante (estilo Material You bem vivo)")"

      SURFACE="$(ask_choice "5. Superfície & Blur my Shell" "glass" \
        "glass|Vidro fosco completo (painel, popups, overview e janelas)" \
        "oled|Vidro profundo estilo OLED" \
        "solid|Mais opaco e leve pra bateria (blur só no painel/overview)")"

      GTK_SIDEBAR="$(ask_choice "6. Sidebar das janelas GTK (Nautilus/Configurações)" "clean" \
        "colorful|Preenchida com a cor de destaque (Graphite Colorful)" \
        "clean|Escura discreta com cor só no item selecionado")"

      BORDER_WIDTH="$(ask_choice "7. Borda dinâmica nas janelas (Tiling Shell)" "1" \
        "2|2px (padrão desktop)" \
        "1|1px (fino elegante pro notebook)" \
        "0|Desligada")"
    fi
  fi

  if [[ "$SKIP_EXTENSIONS" == false ]]; then
    local extras_reply=""
    printf "\n"
    read -r -u "$QUESTION_FD" -p "Instalar também extensões opcionais (Now Playing, Just Perfection, Quick Settings Avatar)? [s/N]: " extras_reply || true
    if [[ "$extras_reply" =~ ^[sSyY]$ ]]; then
      INSTALL_EXTRAS="yes"
    else
      INSTALL_EXTRAS="no"
    fi
  fi

  if [[ "$INSTALL_GDM" == "ask" ]]; then
    local gdm_reply=""
    read -r -u "$QUESTION_FD" -p "Sincronizar o wallpaper também na tela de login (GDM)? (usa sudo) [S/n]: " gdm_reply || true
    if [[ -z "$gdm_reply" || "$gdm_reply" =~ ^[sSyY]$ ]]; then
      INSTALL_GDM="yes"
    else
      INSTALL_GDM="no"
    fi
  fi
}

if [[ "$GDM_ONLY" == false ]]; then
  if [[ "$ASSUME_YES" == false ]]; then
    # With curl | bash, stdin belongs to the script. Prompts use the terminal.
    if { exec {QUESTION_FD}<>/dev/tty; } 2>/dev/null; then
      :
    else
      ASSUME_YES=true
    fi
  fi
  if [[ -z "$INSTALL_MODE" ]]; then
    if [[ -n "$PRESET_ARG" || "$INSTALL_GDM" == "yes" ]]; then
      INSTALL_MODE="cli"
    elif [[ -n "$QUESTION_FD" ]]; then
      INSTALL_MODE="$(ask_choice "Como você quer instalar o GNOME Wallpaper Kit?" "instalar" \
        "instalar|Instalar o app e as extensões; configurar pelo Bocchi Tweaks depois" \
        "cli|Instalar e configurar agora pelo terminal")"
    elif [[ "${NONINTERACTIVE_CONFIGURE:-false}" == true ]]; then
      INSTALL_MODE="cli"
    else
      INSTALL_MODE="instalar"
    fi
  fi

  if [[ "$INSTALL_MODE" == "instalar" && ( -n "$PRESET_ARG" || "$INSTALL_GDM" == "yes" ) ]]; then
    err "Use --preset e --gdm com --configure, ou rode --gdm-only separadamente."
    exit 1
  fi
  if [[ "$INSTALL_MODE" == "cli" && "$ASSUME_YES" == false ]]; then
    run_wizard
  else
    INSTALL_EXTRAS="no"
    [[ "$INSTALL_GDM" != "ask" ]] || INSTALL_GDM="no"
  fi

  if [[ "$INSTALL_MODE" == "cli" ]]; then
    printf '\n'
    info "Receita selecionada:"
    printf '  panel=%s | colors=%s | intensity=%s | polarity=%s | surface=%s | gtk_sidebar=%s | border=%spx\n' \
      "$PANEL" "$COLORS" "$INTENSITY" "$POLARITY" "$SURFACE" "$GTK_SIDEBAR" "$BORDER_WIDTH"
  fi
fi

# 1. Check Arch / CachyOS dependencies
check_dependencies() {
  info "Verificando dependências básicas..."
  local missing=()
  command -v python3 >/dev/null 2>&1 || missing+=("python")
  python3 -c "import cairo, gi; gi.require_version('GdkPixbuf', '2.0'); gi.require_version('Gtk', '4.0'); gi.require_version('Adw', '1'); from gi.repository import Adw, GdkPixbuf, Gio, GLib, Gtk" 2>/dev/null || missing+=("python-gobject" "python-cairo" "gdk-pixbuf2" "gtk4" "libadwaita")
  command -v glib-compile-schemas >/dev/null 2>&1 || missing+=("glib2")
  command -v dconf >/dev/null 2>&1 || missing+=("dconf")
  command -v curl >/dev/null 2>&1 || missing+=("curl")
  command -v gnome-extensions >/dev/null 2>&1 || missing+=("gnome-shell")

  if (( ${#missing[@]} > 0 )); then
    warn "Dependências ausentes: ${missing[*]}"
    if command -v pacman >/dev/null 2>&1; then
      if [[ "$ASSUME_YES" == true ]]; then
        sudo pacman -S --needed --noconfirm "${missing[@]}"
      else
        local ans=""
        if [[ -r /dev/tty ]]; then
          read -r -p "Instalar agora com 'sudo pacman -S --needed ${missing[*]}'? [S/n]: " ans </dev/tty || true
        else
          read -r -p "Instalar agora com 'sudo pacman -S --needed ${missing[*]}'? [S/n]: " ans || true
        fi
        if [[ -z "$ans" || "$ans" =~ ^[sSyY]$ ]]; then
          sudo pacman -S --needed "${missing[@]}"
        else
          err "Dependências obrigatórias ausentes. Abortando."
          exit 1
        fi
      fi
    else
      err "Instale manualmente: ${missing[*]}"
      exit 1
    fi
  fi
  ok "Dependências OK."
}

# 2. Install base themes, icons, extension, CLI, systemd service
install_local_assets() {
  info "Instalando temas base, ícones, extensão Wallpaper Carousel e CLI..."
  mkdir -p "$THEMES_DIR" "$ICONS_DIR" "$EXT_DIR" "$BIN_HOME" "$SYSTEMD_DIR" "$CONFIG_HOME/wallpaper-carousel"

  local state_home="${XDG_STATE_HOME:-$HOME/.local/state}"
  for theme in Graphite-Round-teal-Dark-nord Graphite-Round-teal-nord Graphite-Multicolor-teal-Dark-nord; do
    rm -rf "${THEMES_DIR:?}/$theme"
    cp -a "$ROOT/themes/$theme" "$THEMES_DIR/$theme"
  done
  for css in \
    "$THEMES_DIR/Graphite-Round-teal-Dark-nord/gtk-3.0/gtk.css" \
    "$THEMES_DIR/Graphite-Round-teal-Dark-nord/gtk-3.0/gtk-dark.css" \
    "$THEMES_DIR/Graphite-Round-teal-nord/gtk-4.0/gtk.css" \
    "$THEMES_DIR/Graphite-Round-teal-nord/gtk-4.0/gtk-dark.css"; do
    if [[ -f "$css" ]]; then
      sed -i "s|file:///PORTABLE/wallpaper-carousel-palette/current/palette.css|file://${state_home}/wallpaper-carousel-palette/current/palette.css|g" "$css"
    fi
  done
  ok "Temas base Graphite instalados."

  rm -rf "${ICONS_DIR:?}/WhiteSur-Graphite-Teal"
  cp -a "$ROOT/icons/WhiteSur-Graphite-Teal" "$ICONS_DIR/WhiteSur-Graphite-Teal"
  ok "Base de ícones dinâmicos WhiteSur instalada."

  if [[ -x "$ROOT/scripts/sync-shared.sh" ]]; then
    bash "$ROOT/scripts/sync-shared.sh"
  elif [[ -f "$ROOT/shared/palette.js" ]]; then
    for u in "$EXT_UUID" "$CLIPBOARD_UUID" "$ISLAND_UUID" "$AUDIO_UUID" "$SWITCHER_UUID" "$OSD_UUID" "$BT_BATTERY_UUID"; do
      [[ -d "$ROOT/extension/$u" ]] && cp -f "$ROOT/shared/palette.js" "$ROOT/extension/$u/palette.js"
    done
  fi

  rm -rf "${EXT_DIR:?}/$EXT_UUID"
  cp -a "$ROOT/extension/$EXT_UUID" "$EXT_DIR/$EXT_UUID"
  glib-compile-schemas --strict "$EXT_DIR/$EXT_UUID/schemas"
  ok "Extensão $EXT_UUID instalada e schema compilado."

  if [[ -d "$ROOT/extension/$CLIPBOARD_UUID" ]]; then
    rm -rf "${EXT_DIR:?}/$CLIPBOARD_UUID"
    cp -a "$ROOT/extension/$CLIPBOARD_UUID" "$EXT_DIR/$CLIPBOARD_UUID"
    if [[ -d "$EXT_DIR/$CLIPBOARD_UUID/schemas" ]]; then
      glib-compile-schemas --strict "$EXT_DIR/$CLIPBOARD_UUID/schemas"
    fi
    ok "Extensão $CLIPBOARD_UUID instalada e schema compilado."
  fi

  if [[ -d "$ROOT/extension/$ISLAND_UUID" ]]; then
    rm -rf "${EXT_DIR:?}/$ISLAND_UUID"
    cp -a "$ROOT/extension/$ISLAND_UUID" "$EXT_DIR/$ISLAND_UUID"
    if [[ -d "$EXT_DIR/$ISLAND_UUID/schemas" ]]; then
      glib-compile-schemas --strict "$EXT_DIR/$ISLAND_UUID/schemas"
    fi
    ok "Extensão $ISLAND_UUID instalada e schema compilado."
  fi

  if [[ -d "$ROOT/extension/$AUDIO_UUID" ]]; then
    rm -rf "${EXT_DIR:?}/$AUDIO_UUID"
    cp -a "$ROOT/extension/$AUDIO_UUID" "$EXT_DIR/$AUDIO_UUID"
    if [[ -d "$EXT_DIR/$AUDIO_UUID/schemas" ]]; then
      glib-compile-schemas --strict "$EXT_DIR/$AUDIO_UUID/schemas"
    fi
    ok "Extensão $AUDIO_UUID instalada."
  fi

  if [[ -d "$ROOT/extension/$SWITCHER_UUID" ]]; then
    rm -rf "${EXT_DIR:?}/$SWITCHER_UUID"
    cp -a "$ROOT/extension/$SWITCHER_UUID" "$EXT_DIR/$SWITCHER_UUID"
    if [[ -d "$EXT_DIR/$SWITCHER_UUID/schemas" ]]; then
      glib-compile-schemas --strict "$EXT_DIR/$SWITCHER_UUID/schemas"
    fi
    ok "Extensão $SWITCHER_UUID instalada."
  fi

  if [[ -d "$ROOT/extension/$OSD_UUID" ]]; then
    rm -rf "${EXT_DIR:?}/$OSD_UUID"
    cp -a "$ROOT/extension/$OSD_UUID" "$EXT_DIR/$OSD_UUID"
    if [[ -d "$EXT_DIR/$OSD_UUID/schemas" ]]; then
      glib-compile-schemas --strict "$EXT_DIR/$OSD_UUID/schemas"
    fi
    ok "Extensão $OSD_UUID instalada."
  fi

  if [[ -d "$ROOT/extension/$BT_BATTERY_UUID" ]]; then
    rm -rf "${EXT_DIR:?}/$BT_BATTERY_UUID"
    cp -a "$ROOT/extension/$BT_BATTERY_UUID" "$EXT_DIR/$BT_BATTERY_UUID"
    if [[ -d "$EXT_DIR/$BT_BATTERY_UUID/schemas" ]]; then
      glib-compile-schemas --strict "$EXT_DIR/$BT_BATTERY_UUID/schemas"
    fi
    ok "Extensão $BT_BATTERY_UUID instalada."
  fi

  install -m 0755 "$ROOT/bin/wallpaper-style" "$BIN_HOME/wallpaper-style"
  install -m 0755 "$ROOT/bin/bocchi-tweaks" "$BIN_HOME/bocchi-tweaks"
  mkdir -p "$DATA_HOME/bocchi-bento"
  install -m 0644 "$ROOT/shared/bento/components/"{gtk.css,gtk_tab_indicator.py,bocchi_bento_motion.py} \
    "$DATA_HOME/bocchi-bento/"
  mkdir -p "$DATA_HOME/applications" "$DATA_HOME/icons/hicolor/scalable/apps"
  install -m 0644 "$ROOT/app/com.bocchi.Tweaks.desktop" "$DATA_HOME/applications/com.bocchi.Tweaks.desktop"
  install -m 0644 "$ROOT/app/com.bocchi.Tweaks.svg" "$DATA_HOME/icons/hicolor/scalable/apps/com.bocchi.Tweaks.svg"
  update-desktop-database "$DATA_HOME/applications" 2>/dev/null || true
  gtk-update-icon-cache -f -t "$DATA_HOME/icons/hicolor" 2>/dev/null || true
  install -m 0644 "$ROOT/systemd/wallpaper-carousel-palette.service" "$SYSTEMD_DIR/wallpaper-carousel-palette.service"
  ok "App Bocchi Tweaks, CLI wallpaper-style e serviço systemd instalados."
}

# 3. Install missing GNOME Shell extensions from extensions.gnome.org
install_ego_extension() {
  local uuid="$1"
  if [[ -d "$EXT_DIR/$uuid" || -d "/usr/share/gnome-shell/extensions/$uuid" ]]; then
    ok "Já instalada: $uuid"
    return 0
  fi

  local shell_ver
  shell_ver="$(gnome-shell --version 2>/dev/null | awk '{print $3}')"
  if [[ -z "$shell_ver" ]]; then
    warn "Não foi possível detectar a versão do GNOME Shell para baixar $uuid."
    return 1
  fi

  local major="${shell_ver%%.*}"
  local tmpzip
  tmpzip="$(mktemp --suffix=.zip)"
  local dl_url=""
  dl_url="$(python3 - "$uuid" "$shell_ver" "$major" <<'PY'
import json, sys, urllib.parse, urllib.request
uuid, full_ver, major = sys.argv[1:4]
for ver in (full_ver, major):
    url = f"https://extensions.gnome.org/extension-info/?uuid={urllib.parse.quote(uuid)}&shell_version={urllib.parse.quote(ver)}"
    try:
        with urllib.request.urlopen(url, timeout=15) as resp:
            info = json.loads(resp.read().decode())
        if info.get("download_url"):
            print("https://extensions.gnome.org" + info["download_url"])
            sys.exit(0)
    except Exception:
        continue
sys.exit(1)
PY
  )" || true

  if [[ -z "$dl_url" ]]; then
    warn "Não encontrei versão compatível de $uuid para GNOME $shell_ver em extensions.gnome.org."
    rm -f "$tmpzip"
    return 1
  fi

  if curl -fsSL "$dl_url" -o "$tmpzip" && gnome-extensions install --force "$tmpzip" >/dev/null 2>&1; then
    ok "Baixada e instalada: $uuid"
  else
    warn "Falha ao instalar $uuid (você pode instalar depois pelo Extension Manager)."
  fi
  rm -f "$tmpzip"
}

install_gnome_extensions() {
  if [[ "$SKIP_EXTENSIONS" == true ]]; then
    warn "Pulando download de extensões do extensions.gnome.org (--skip-extensions)."
    return
  fi

  info "Verificando extensões essenciais do GNOME..."
  local essential=(
    "user-theme@gnome-shell-extensions.gcampax.github.com"
    "blur-my-shell@aunetx"
    "tilingshell@ferrarodomenico.com"
    "appindicatorsupport@rgcjonas.gmail.com"
  )
  for uuid in "${essential[@]}"; do
    install_ego_extension "$uuid" || true
  done

  if [[ "$INSTALL_EXTRAS" == "yes" ]]; then
    info "Verificando extensões opcionais..."
    local optional=(
      "nowplaying@epogonii.github.io"
      "just-perfection-desktop@just-perfection"
      "quick-settings-avatar@d-go"
    )
    for uuid in "${optional[@]}"; do
      install_ego_extension "$uuid" || true
    done
  fi
}

# 4. Write style.json, apply dconf/gsettings, enable extensions & palette service
configure_desktop() {
  info "Salvando receita de estilo e configurando GNOME..."
  cat > "$STYLE_FILE" <<EOF
{
  "panel": "$PANEL",
  "colors": "$COLORS",
  "intensity": "$INTENSITY",
  "polarity": "$POLARITY",
  "surface": "$SURFACE",
  "gtk_sidebar": "$GTK_SIDEBAR",
  "window_buttons": "$WINDOW_BUTTONS",
  "border_width": $BORDER_WIDTH
}
EOF

  # Enable Blur my Shell preset
  if [[ "$SURFACE" == "solid" ]]; then
    dconf load /org/gnome/shell/extensions/blur-my-shell/ < "$ROOT/presets/blur-my-shell-light.dconf"
  else
    dconf load /org/gnome/shell/extensions/blur-my-shell/ < "$ROOT/presets/blur-my-shell-glass.dconf"
  fi
  if [[ "$PANEL" == "ghost" ]]; then
    dconf write /org/gnome/shell/extensions/blur-my-shell/panel/blur false
  fi
  ok "Blur my Shell configurado ($SURFACE)."

  # Configure Tiling Shell border
  if (( BORDER_WIDTH > 0 )); then
    dconf write /org/gnome/shell/extensions/tilingshell/enable-window-border true
    dconf write /org/gnome/shell/extensions/tilingshell/window-use-custom-border-color true
    dconf write /org/gnome/shell/extensions/tilingshell/window-border-width "uint32 $BORDER_WIDTH"
  else
    dconf write /org/gnome/shell/extensions/tilingshell/enable-window-border false
  fi

  # Configure GNOME base theme settings
  local scheme="prefer-dark"
  [[ "$POLARITY" == "light" ]] && scheme="default"
  gsettings set org.gnome.desktop.interface color-scheme "$scheme"
  gsettings set org.gnome.desktop.interface gtk-theme "Bocchi-Material"
  dconf write /org/gnome/shell/extensions/user-theme/name "'Bocchi-Material'"

  # Configure default wallpaper folder if empty
  local cur_folder
  cur_folder="$(dconf read /org/gnome/shell/extensions/wallpaper-carousel/folder 2>/dev/null || true)"
  if [[ -z "$cur_folder" || "$cur_folder" == "''" ]]; then
    for candidate in "$HOME/Imagens/Wallpapers" "$HOME/Pictures/Wallpapers" "$HOME/Imagens" "$HOME/Pictures"; do
      if [[ -d "$candidate" ]]; then
        dconf write /org/gnome/shell/extensions/wallpaper-carousel/folder "'$candidate'"
        break
      fi
    done
  fi

  # Enable extensions (will activate immediately if already known, or on next login)
  for uuid in \
    "$EXT_UUID" \
    "$CLIPBOARD_UUID" \
    "$ISLAND_UUID" \
    "$AUDIO_UUID" \
    "$SWITCHER_UUID" \
    "$OSD_UUID" \
    "$BT_BATTERY_UUID" \
    "user-theme@gnome-shell-extensions.gcampax.github.com" \
    "blur-my-shell@aunetx" \
    "tilingshell@ferrarodomenico.com" \
    "appindicatorsupport@rgcjonas.gmail.com" \
    "nowplaying@epogonii.github.io" \
    "just-perfection-desktop@just-perfection" \
    "quick-settings-avatar@d-go"; do
    if [[ -d "$EXT_DIR/$uuid" || -d "/usr/share/gnome-shell/extensions/$uuid" ]]; then
      gnome-extensions enable "$uuid" >/dev/null 2>&1 || true
    fi
  done

  # Generate initial dynamic palette & start systemd watcher
  info "Gerando paleta OKLCH inicial a partir do wallpaper atual..."
  if python3 -B "$EXT_DIR/$EXT_UUID/wallpaper_palette.py" --install; then
    ok "Paleta OKLCH aplicada!"
  else
    warn "Sem wallpaper local configurado no GNOME agora — assim que você escolher um wallpaper, a paleta aplica automaticamente."
  fi

  systemctl --user daemon-reload
  systemctl --user enable --now wallpaper-carousel-palette.service
  ok "Serviço wallpaper-carousel-palette.service ativo!"
}

fetch_bundle_if_needed() {
  if [[ -n "$ROOT" && -d "$ROOT/extension/$EXT_UUID" && -d "$ROOT/themes" ]]; then
    return 0
  fi
  info "Baixando pacote gnome-wallpaper-kit do GitHub..."
  TMP_BUNDLE="$(mktemp -d)"
  curl -fsSL "$REPO_TARBALL" | tar -xz -C "$TMP_BUNDLE"
  ROOT="$(find "$TMP_BUNDLE" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
  if [[ -z "$ROOT" || ! -d "$ROOT/extension/$EXT_UUID" ]]; then
    err "Falha ao baixar/extrair o pacote do GitHub."
    exit 1
  fi
  ok "Pacote baixado."
}

install_gdm_sync() {
  if [[ "$INSTALL_GDM" != "yes" ]]; then
    return 0
  fi
  info "Configurando sincronização de wallpaper na tela de login (GDM)..."
  if [[ -f /var/lib/wallpaper-carousel/installed ]]; then
    if [[ ! -d /var/lib/wallpaper-carousel/theme ]] ||
       ! cmp -s "$ROOT/scripts/gdm_setup.py" /usr/lib/wallpaper-carousel/gdm_setup.py ||
       ! cmp -s "$ROOT/greeter/extension.js" "/usr/share/gnome-shell/extensions/wallpaper-carousel-greeter@alicerce.local/extension.js"; then
      sudo python3 "$ROOT/scripts/gdm_setup.py" update --user "$USER"
      ok "Complemento GDM atualizado."
    else
      ok "Complemento GDM já instalado."
    fi
  else
    if [[ -r /dev/tty ]]; then
      sudo python3 "$ROOT/scripts/gdm_setup.py" install --user "$USER" </dev/tty
    else
      sudo python3 "$ROOT/scripts/gdm_setup.py" install --user "$USER"
    fi
    ok "Complemento GDM instalado."
  fi

  dconf write /org/gnome/shell/extensions/wallpaper-carousel/sync-gdm true

  local helper="$EXT_DIR/$EXT_UUID/prepare-greeter.js"
  if [[ ! -f "$helper" ]]; then
    helper="$ROOT/extension/$EXT_UUID/prepare-greeter.js"
  fi
  local cur_path=""
  cur_path="$(python3 - <<'PY'
from gi.repository import Gio
iface = Gio.Settings.new("org.gnome.desktop.interface")
bg = Gio.Settings.new("org.gnome.desktop.background")
key = "picture-uri-dark" if iface.get_string("color-scheme") == "prefer-dark" else "picture-uri"
uri = bg.get_string(key) or bg.get_string("picture-uri")
print(Gio.File.new_for_uri(uri).get_path() or "" if uri else "")
PY
  )" || true
  if [[ -n "$cur_path" && -f "$cur_path" ]]; then
    if gjs -m "$helper" "$cur_path"; then
      ok "Wallpaper atual publicado no GDM (/var/lib/wallpaper-carousel/images/current.png)!"
    else
      warn "Não foi possível publicar o wallpaper atual agora; escolha um wallpaper no carrossel para sincronizar."
    fi
    local palette_py="$EXT_DIR/$EXT_UUID/wallpaper_palette.py"
    [[ -f "$palette_py" ]] || palette_py="$ROOT/extension/$EXT_UUID/wallpaper_palette.py"
    if [[ -d /var/lib/wallpaper-carousel/theme && -f "$palette_py" ]]; then
      if python3 -B "$palette_py" --install --image "$cur_path" >/dev/null 2>&1; then
        ok "Tema OKLCH do Shell publicado no GDM (/var/lib/wallpaper-carousel/theme/gnome-shell.css)!"
      fi
    fi
  else
    warn "Nenhum wallpaper local ativo encontrado agora; assim que aplicar um pelo carrossel, ele sincroniza no GDM."
  fi
}

check_dependencies
fetch_bundle_if_needed
if [[ "$GDM_ONLY" == true ]]; then
  install_gdm_sync
  printf "\n%s✓ Sincronização do GDM pronta!%s (efeito visível no próximo login/boot)\n\n" "$GREEN$BOLD" "$RESET"
  exit 0
fi
install_local_assets
install_gnome_extensions
if [[ "$INSTALL_MODE" == "instalar" ]]; then
  systemctl --user daemon-reload || warn "O serviço de paleta ficará disponível na próxima sessão."
  ok "App e extensões instalados. Abra o Bocchi Tweaks pelo menu para configurar."
  exit 0
fi
configure_desktop
install_gdm_sync

printf "\n%s✓ Instalação concluída!%s\n" "$GREEN$BOLD" "$RESET"
printf "  • App visual: %sBocchi Tweaks%s (procure no menu de apps ou rode %sbocchi-tweaks%s)\n" "$BOLD" "$RESET" "$DIM" "$RESET"
printf "  • Tema dinâmico: %sBocchi-Material%s + %sBocchi-Icons%s\n" "$BOLD" "$RESET" "$BOLD" "$RESET"
printf "  • Atalho do carrossel: %sSuper+Alt+W%s (ou ícone na barra superior)\n" "$BOLD" "$RESET"
printf "  • CLI rápido: %swallpaper-style%s (ex.: %swallpaper-style preset island%s)\n" "$BOLD" "$RESET" "$DIM" "$RESET"
printf "  • Se alguma extensão foi instalada agora (Wayland), %sencerre a sessão e entre novamente%s para o GNOME Shell carregá-la.\n\n" "$YELLOW" "$RESET"
