# GNOME Wallpaper Kit · Bocchi Tweaks & Bocchi Material

Setup completo e modular de **tema dinâmico OKLCH (`Bocchi-Material` + `Bocchi-Icons`)** para GNOME (CachyOS / Arch Linux) com o app nativo GTK 4 / Libadwaita **Bocchi Tweaks** — adapta automaticamente **GTK 3/4**, **GNOME Shell**, **pastas**, **botões de janela** e **borda do Tiling Shell** às cores do seu wallpaper, com **Blur my Shell** e **Wallpaper Carousel** (incluindo **Favoritos**, **sorteio no boot**, **rotação periódica** e **GDM**).

## O que vem incluído

- **App nativo `Bocchi Tweaks`** (GTK 4 + Libadwaita, aparece direto no menu de apps do GNOME):
  - **Prévia ao vivo** do painel, janela, Quick Settings e paleta extraída do wallpaper atual.
  - Presets de 1 clique (*Desktop*, *Notebook Clean*, *Ilha Vidro*, *OLED Fantasma*).
  - Controle visual de cores OKLCH, formato do painel, **Blur my Shell**, sidebar GTK, borda do Tiling Shell, **botões de janela** (direita/esquerda, minimizar/maximizar, estilos Graphite/macOS/OKLCH/minimalista), Favoritos, GDM e saúde do setup.
- **Tema unificado `Bocchi-Material` + `Bocchi-Icons`**: GTK 3, GTK 4, GNOME Shell e pastas dinâmicas sob um único tema limpo.

- **Motor OKLCH dinâmico (`wallpaper-carousel-palette.service`)**: extrai cor primária + secundária harmônica do wallpaper atual, gera superfícies neutras tingidas (sem puxar azulado em wallpapers quentes) e mantém contraste WCAG alto.
- **Extensão `wallpaper-carousel@alicerce.local`**:
  - Carrossel animado (`Super+Alt+W`) para `Imagens`, `Workshop` (opcional) e `Favoritos`.
  - Favoritar com a estrela ou tecla `F`, selo dourado nos cards, sorteio no boot (sem disparar ao desbloquear a tela) e rotação automática entre favoritos (adiada durante tela cheia/jogos).
  - Captura PNG completa (sem faixa cinza) quando usado com Wallpaper Engine.
- **Extensão `nandomo-clipboard@is-suzart` (Nandomo Clipboard)**:
  - Painel centralizado de área de transferência com histórico de textos, imagens, fixados, emojis, kaomojis e GIFs do Klipy.
- **Temas base portáveis**: `Graphite` (GTK 3/4 + GNOME Shell com padronização `#panelCenter` e legibilidade para `Blur my Shell`) + pastas `WhiteSur-Graphite-Teal`.
- **Extensões essenciais instaladas automaticamente** (se faltarem) via API oficial do `extensions.gnome.org` para a versão exata do seu GNOME Shell:
  - `user-theme` (User Themes)
  - `blur-my-shell` (Blur my Shell — configurado automaticamente)
  - `tilingshell` (Tiling Shell — borda dinâmica seguindo o wallpaper)
  - `appindicatorsupport` (Ícones na bandeja)
  - *Opcionais no wizard:* `nowplaying`, `just-perfection`, `quick-settings-avatar`.
- **CLI `wallpaper-style`**: troque qualquer variação depois de instalado em segundos.

## Instalação rápida (CachyOS / Arch)

### Em 1 comando (sem precisar clonar nem ter `git`):

```bash
curl -fsSL https://raw.githubusercontent.com/is-suzart/gnome-wallpaper-kit/main/install.sh | bash
```

Ou já passando um preset direto:

```bash
curl -fsSL https://raw.githubusercontent.com/is-suzart/gnome-wallpaper-kit/main/install.sh | bash -s -- --preset notebook --gdm
curl -fsSL https://raw.githubusercontent.com/is-suzart/gnome-wallpaper-kit/main/install.sh | bash -s -- --preset island --yes
```

### Ativar apenas o wallpaper na tela de login (GDM) depois de instalado:

```bash
curl -fsSL https://raw.githubusercontent.com/is-suzart/gnome-wallpaper-kit/main/install.sh | bash -s -- --gdm-only
```

### Ou clonando o repositório:

```bash
git clone https://github.com/is-suzart/gnome-wallpaper-kit.git
cd gnome-wallpaper-kit
./install.sh
```

### Instalação com preset direto (sem perguntas)

```bash
./install.sh --preset notebook --yes   # Clean pro notebook (Barra Vidro + Mono + Sidebar discreta)
./install.sh --preset desktop --yes    # Setup completo (Pílulas + Dual + Vidro + Sidebar Accent)
./install.sh --preset island --yes     # Ilha Flutuante + Dual Puro + Vidro
./install.sh --preset oled --yes       # Fantasma + Soft + OLED Profundo + Borda 1px
```

## Trocar variações depois de instalado

```bash
wallpaper-style                                         # Menu interativo
wallpaper-style show                                    # Ver receita atual
wallpaper-style preset island                           # Trocar preset na hora
wallpaper-style set panel=ghost colors=mono surface=oled gtk_sidebar=clean border_width=1
```

### Eixos disponíveis (`~/.config/wallpaper-carousel/style.json`)

| Eixo | Opções |
|---|---|
| `panel` | `pills` · `island` · `glass-bar` · `ghost` |
| `colors` | `dual` · `dual-pure` · `mono` · `soft` · `multicolor` |
| `intensity` | `subtle` · `balanced` · `vibrant` |
| `polarity` | `dark` · `oled` · `light` |
| `surface` | `glass` · `oled` · `solid` |
| `gtk_sidebar` | `colorful` · `clean` |
| `window_buttons` | `graphite` · `macos` · `accent` · `minimal` |
| `border_width` | `0` · `1` · `2` · `3` |

> **Nota (Wayland):** o tema dinâmico e as cores entram no ar na hora, mas para o GNOME Shell carregar extensões recém-instaladas em Wayland, encerre a sessão e faça login novamente ao final.
