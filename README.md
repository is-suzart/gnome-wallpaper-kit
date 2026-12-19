# GNOME Wallpaper Kit · Bocchi Tweaks & Bocchi Material

Setup completo e modular de **tema dinâmico OKLCH (`Bocchi-Material` + `Bocchi-Icons`)** para GNOME (CachyOS / Arch Linux) com o app nativo GTK 4 / Libadwaita **Bocchi Tweaks** — adapta automaticamente **GTK 3/4**, **GNOME Shell**, **pastas**, **botões de janela** e **borda do Tiling Shell** às cores do seu wallpaper, com **Blur my Shell** e **Wallpaper Carousel** (incluindo **Favoritos**, **sorteio no boot**, **rotação periódica** e **GDM**).

## O que vem incluído

- **App nativo `Bocchi Tweaks`** (GTK 4 + Libadwaita, aparece direto no menu de apps do GNOME):
  - **Prévia ao vivo** do painel, janela, Quick Settings e paleta extraída do wallpaper atual.
  - Presets de 1 clique (*Desktop*, *Notebook Clean*, *Ilha Vidro*, *OLED Fantasma*).
  - Controle visual de cores OKLCH, **Dia e Noite** (Escuro de dia ↔ OLED à noite por horário ou Luz Noturna do GNOME, com wallpapers opcionais por turno), formato do painel, **Blur my Shell**, sidebar GTK, borda do Tiling Shell, **botões de janela** (direita/esquerda, minimizar/maximizar, estilos Graphite/macOS/OKLCH/minimalista), **Integrações** (Ptyxis, Alacritty, Discord/Vencord, btop e Editor VS Code/Antigravity IDE), Favoritos, GDM e saúde do setup.
- **Tema unificado `Bocchi-Material` + `Bocchi-Icons`**: GTK 3, GTK 4, GNOME Shell e pastas dinâmicas sob um único tema limpo.

- **Motor OKLCH dinâmico (`wallpaper-carousel-palette.service`)**: extrai cor primária + secundária harmônica do wallpaper atual, gera superfícies neutras tingidas (sem puxar azulado em wallpapers quentes) e mantém contraste WCAG alto.
- **Extensão `wallpaper-carousel@alicerce.local`**:
  - Carrossel animado (`Super+Alt+W`) para `Imagens`, `Workshop` (opcional) e `Favoritos`.
  - Transições GPU customizáveis para o wallpaper (**Zoom Blur** padrão, **Circular Grow** a partir do cursor, **Diagonal Wipe** e **Organic Burn** com brilho OKLCH), compatíveis com wallpapers estáticos e Wallpaper Engine, e sincronizadas com o término da troca antes de recarregar a paleta.
  - Favoritar com a estrela ou tecla `F`, selo dourado nos cards, sorteio no boot (sem disparar ao desbloquear a tela) e rotação automática entre favoritos (adiada durante tela cheia/jogos).
  - Captura PNG completa (sem faixa cinza) quando usado com Wallpaper Engine.
- **Extensão `bocchi-island@is-suzart` (Bocchi Island)**:
  - Transforma o popover central do relógio em um Hub estilo Dux Shell / Material 3 Bento com transições animadas entre abas (pílula deslizante, slide direcional + crossfade e morph suave de altura): **Overview** (relógio com tint OKLCH, clima compacto clicável, calendário alinhado de 7 colunas, mini-player MPRIS e card arredondado de notificações com estado vazio limpo, *Limpar tudo* e toggle de *Não perturbe*), **Media** (card hero grande com capa borrada, capa circular, barra de progresso ondulada animada e seletor MPRIS), **Weather** (clima ao vivo via Open-Meteo, arco solar/lunar em Cairo e previsão Diária/Por hora) e **Settings** (ajustes pontuais inline: escolha entre 4 cores extraídas do wallpaper, intensidade do tema, transição do wallpaper, modo Dark/OLED/Light e estilo do painel, além de atalho para sortear wallpaper e abrir o Bocchi Tweaks).
- **Extensão `bocchi-audio@is-suzart` (Bocchi Audio)**:
  - Mantém a seta `>` do slider de volume no Quick Settings sempre visível (mesmo com apenas 1 saída) e adiciona abas **Apps | Saídas** no cabeçalho do submenu: abre direto em **Apps** quando há áudio tocando, com volume por aplicativo via `Gvc.MixerControl`, botão de mute no ícone, VU meter ao vivo sob demanda (`parec`) e pílula clicável para trocar a saída de áudio de um app específico (ex: Discord no fone e jogo no alto-falante).
- **Extensão `bocchi-switcher@is-suzart` (Bocchi Switcher)**:
  - Substitui o `Alt+Tab` padrão por um switcher **Glass Bento OKLCH** com card de preview real ao vivo da janela selecionada (miniatura `Clutter.Clone` arredondada, título completo, badge de workspace e botão fechar) + dock flutuante de ícones com pílula deslizante elástica, atalhos `1`–`9`, `W`/`F4` para fechar e `M` para minimizar.
- **Extensão `bocchi-osd@is-suzart` (Bocchi OSD)**:
  - Substitui os pop-ups de volume, brilho e teclado por uma cápsula flutuante **Glass Bento OKLCH** com badge circular, nome do dispositivo de áudio ativo, percentual numérico e barra animada suave.
- **Extensão `bocchi-bt-battery@is-suzart` (Bocchi Bluetooth Battery)**:
  - Exibe bateria Bluetooth em cards Bento no submenu do Quick Settings, no subtítulo do toggle Bluetooth e na barra superior, com leitura individual de **Esquerdo (E), Direito (D) e Case** via Google Fast Pair (`RFCOMM`) e fallback automático via `org.bluez.Battery1`.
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

O instalador pergunta primeiro se você prefere **só instalar** ou **instalar e configurar pelo terminal**. No primeiro modo, o Bocchi Tweaks abre na configuração inicial. Ali você pode escolher as extensões e ativar o tema dinâmico. A tela também fica disponível na barra lateral.

Use `--install-only` para escolher diretamente a instalação, ou `--configure` para abrir o configurador no terminal. Sem um terminal interativo, a instalação simples é o padrão. `--preset` e `--yes` continuam selecionando a configuração via CLI, a menos que você peça explicitamente a instalação simples.

Ou já passando um preset direto:

```bash
curl -fsSL https://raw.githubusercontent.com/is-suzart/gnome-wallpaper-kit/main/install.sh | bash -s -- --preset notebook --gdm
curl -fsSL https://raw.githubusercontent.com/is-suzart/gnome-wallpaper-kit/main/install.sh | bash -s -- --preset island --yes
```

### Instalar ou atualizar o complemento da tela de login (GDM)

```bash
curl -fsSL https://raw.githubusercontent.com/is-suzart/gnome-wallpaper-kit/main/install.sh | bash -s -- --gdm-only
```

Em **Bocchi Tweaks → Temas**, escolha separadamente o cursor, os ícones, o tema GTK e o tema do GNOME Shell. A prévia permite experimentar o ponteiro antes de clicar em **Aplicar**. A opção **Aplicar também à tela de login (GDM)** pede autorização administrativa (para cursor, ícones e GTK) e entra em vigor no próximo início do greeter. Quando o tema Shell ativo é o **Bocchi Material** e a sincronização com o GDM está ligada, as cores OKLCH do Shell da tela de login acompanham o wallpaper automaticamente **sem pedir senha** a cada troca.

Na sessão, as pastas acompanham as cores do wallpaper com qualquer tema de ícones, inclusive nas trocas do Carrossel. O Bocchi recolore SVGs de pasta compatíveis do tema escolhido e usa as pastas dinâmicas do Bocchi como alternativa. Os ícones de aplicativos e os ícones simbólicos continuam vindo do tema escolhido.

Em **Temas → Flatpak**, é possível ativar o Bocchi Material para os Flatpaks GTK da conta de uma vez. A opção é desligada por padrão. Ela compartilha em modo somente leitura a configuração do GTK 4 e os arquivos do tema e da paleta. A integração GTK 3 usa a seleção de tema da sessão. Feche e reabra os aplicativos para carregar as permissões e as cores. Ao desativar, o Bocchi retira as permissões que adicionou e preserva os demais overrides.

### Ou clonando o repositório:

```bash
git clone https://github.com/is-suzart/gnome-wallpaper-kit.git
cd gnome-wallpaper-kit
./install.sh
```

### Instalação com preset direto (sem perguntas)

```bash
./install.sh --preset notebook --yes   # Clean pro notebook (Barra Vidro + Mono + Sidebar discreta)
./install.sh --preset desktop --yes    # Setup completo (Pílulas + Dual + Vidro + Sidebar Bento)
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
| `gtk_sidebar` | `bento` · `clean` · `colorful` |
| `window_buttons` | `graphite` · `macos` · `accent` · `minimal` |
| `border_width` | `0` · `1` · `2` · `3` |
| `seed_index` | `0` (padrão) · `1` · `2` · `3` (cores alternativas do wallpaper) |

## Documentação de Design

Consulte o [Bocchi Material — Design System & Guia de UI](docs/DESIGN_SYSTEM.md) para tokens dinâmicos OKLCH, escala de raios e espaçamentos, regras do grid Bento, catálogo de componentes, padrões de animação e boas práticas para GNOME Shell 51.

> **Nota (Wayland):** o tema dinâmico e as cores entram no ar na hora, mas para o GNOME Shell carregar extensões recém-instaladas em Wayland, encerre a sessão e faça login novamente ao final.

## Ryo

Editor local em Rust/GTK4 com abas, formatação, salvamento automático e um
painel lateral no GNOME. Instale com `./notes/install.sh`.
[Instalação, atalhos e arquitetura](notes/README.md).
