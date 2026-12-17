# Bocchi Material — Design System & Guia de UI

Guia vivo de identidade visual, tokens, componentes, animações e boas práticas do **GNOME Wallpaper Kit** (`Bocchi-Material`, `Bocchi Tweaks`, `Bocchi Island`, `Wallpaper Carousel` e `Nandomo Clipboard`) para **GNOME Shell 51 (St / Clutter)** e **GTK 4 / Libadwaita**.

---

## Componentes compartilhados

O **Overview do Bocchi Island** é a referência visual. Cards, pílulas tonais
e botões circulares do Island, do Tweaks e do Notes usam os componentes em
[`shared/bento/`](../shared/bento/README.md). O indicador deslizante também é
compartilhado pelos três apps. A barra ondulada da aba Mídia está no mesmo
conjunto de componentes.

## 1. Filosofia de Design

O visual **Bocchi Material** combina quatro pilares:

1. **Material 3 Expressivo + Bento Grid** — cada bloco de informação vive em seu próprio card arredondado, com hierarquia clara entre o elemento principal (tingido pela cor de acento) e superfícies neutras de apoio.
2. **Cor Dinâmica OKLCH** — nenhuma cor de destaque fixa (`#3584e4` etc.). Tudo reage automaticamente à paleta extraída do wallpaper atual, preservando contraste WCAG em modos **Escuro**, **OLED** e **Claro**.
3. **Profundidade Translúcida (Vidro Fosco)** — camadas semitransparentes com bordas sutis (`1px`) projetadas para funcionar sobre o blur do **Blur my Shell** sem perder legibilidade em wallpapers claros ou saturados.
4. **Movimento com Propósito e Higiene Nativa** — animações curtas, direcionais e interrompíveis (sem travar em cliques rápidos) e integração 100% reversível com o GNOME Shell.

---

## 2. Sistema de Cores & Tokens Dinâmicos (OKLCH)

### Origem única da verdade
O serviço `wallpaper-carousel-palette.service` gera a paleta ativa em:

```text
~/.local/state/wallpaper-carousel-palette/current/palette.css
```

Extensões do GNOME Shell compartilham a **mesma fonte única de verdade** em [shared/palette.js](../shared/palette.js) (`PaletteWatcher`, `hexToRgb`, `hexToRgbaCss`, `contrastOnHex`, `bocchiSurfaceCss`, `bocchiCardCss`, `bocchiAccentCardCss`, `bocchiTonalPillCss`), sincronizada automaticamente para `bocchi-island@is-suzart`, `nandomo-clipboard@is-suzart` e `wallpaper-carousel@alicerce.local` via [scripts/sync-shared.sh](../scripts/sync-shared.sh) (executado também pelo `install.sh`), com debounce de `180ms` e fallback automático para Dark/Light conforme `org.gnome.desktop.interface color-scheme`.

### Tokens semânticos

| Token | Papel visual | Origem CSS (`palette.css`) | Uso recomendado |
|---|---|---|---|
| `surface` | Base do popup / painel | `wc_292e38` | Fundo estrutural de containers maiores |
| `card` | Superfície Bento padrão | `wc_313744` | Cards de calendário, clima, notificações, mídia |
| `cardAlt` | Superfície elevada / interativa | `wc_404859` | Botões tonais ativos, chips selecionados, hover |
| `deep` | Camada recuada | `wc_23272f` | Fundos de gráficos, inputs, áreas de contraste |
| `fg` | Texto e ícones primários | `wc_f9fafb` | Títulos, horas, números de destaque |
| `muted` | Texto secundário / legendas | `wc_d4dbe3` | Datas, artistas, legendas, ícones inativos |
| `accent` | Cor primária do wallpaper | `wc_83b9b8` | Dia atual, botão play, indicador ativo, foco |
| `accentSoft` | Acento suave / gradiente | `wc_63a6a5` | Arcos, ondas de áudio, estados intermediários |
| `secondary` | Cor secundária harmônica | `wc_secondary` | Acentos complementares e variações dual-tone |
| `light` | Polaridade detectada (`boolean`) | Luminância de `surface > 0.55` | Ajustar opacidades para modo Claro vs Escuro |

### Receita de opacidades sobre Vidro Fosco

Use `hexToRgbaCss(hex, alpha)` e `contrastOnHex(hex)` para manter consistência entre wallpapers escuros, claros e vibrantes:

| Superfície | Modo Escuro / OLED | Modo Claro | Borda |
|---|---|---|---|
| **Card Bento padrão** | `card` a `0.72` | `card` a `0.88` | `1px solid` `fg` (`0.08` dark / `0.09` light) |
| **Card Hero com tint de acento** (ex.: Relógio) | `accent` a `0.18` | `accent` a `0.22` | `1px solid` `accent` (`0.30` dark / `0.34` light) |
| **Pílula ativa na Tab Bar** | `accent` a `0.22` | `accent` a `0.24` | `none` |
| **Badge circular de estado vazio** | `accent` a `0.14` | `accent` a `0.16` | `1px solid` `accent` (`0.22`) |
| **Botão tonal habilitado** | `cardAlt` a `0.85` | `cardAlt` a `0.92` | `none` (pílula larga) ou `1px solid` `fg` `0.08` (ícone circular) |
| **Botão tonal desabilitado** | `fg` a `0.065` | `fg` a `0.07` | `none` |
| **Célula sutil de grid** (ex.: dia do mês) | `fg` a `0.04` | `fg` a `0.04` | `none` |
| **Elemento sobre `accent` sólido** | `contrastOnHex(accent)` (`#15181e` ou `#f8fafc`) | idem | `none` |

---

## 3. Geometria, Espaçamento & Layout Bento

### Escala de `border-radius`

| Valor | Onde aplicar |
|---|---|
| `18px` | Cards Bento principais (Calendário, Notificações, Media Hero) e pílulas largas de `36px` de altura |
| `16px` | Cards médios (Relógio, Clima compacto, Weather Hero) |
| `13px`–`14px` | Mini-cards (Now Playing), notificações individuais (`.message`) e pílula da aba (`height: 26px`) |
| `9px`–`10px` | Células do calendário, botão Play compacto, controles pequenos |
| `999px` | Apenas elementos **quadrados/circulares** (badges `48×48`, botões `30×30`, avatares) |

> **Atenção:** evite `border-radius: 999px` em pílulas horizontais largas no GNOME Shell (`St`). Use sempre exatamente `height / 2` (ex.: `height: 36px; border-radius: 18px;`) — veja a seção [Armadilhas do GNOME Shell 51](#7-armadilhas-e-boas-práticas-no-gnome-shell-51).

### Escala de espaçamento
- **Gaps internos compactos:** `4px` (ícone + label), `6px` (linhas de texto / cards de notificação), `8px` (botões de ação no rodapé).
- **Gap entre cards Bento:** `10px` (consistente entre colunas e entre blocos verticais).
- **Padding de cards:** `12px`–`14px` (cards médios/grandes), `8px 12px` (mini-cards compactos).
- **Largura canônica da Ilha (`Bocchi Island`):** `636px` (no Overview: coluna esquerda fixa `314px` + `10px` gap + coluna direita expansível `312px`).

### Regras do Grid Bento
1. **Máximo de 2 colunas principais** em popovers (~640px). Mais colunas fragmentam a leitura.
2. **Apenas 1 card hero com tint de acento por visão** (ex.: o relógio no Overview), criando um ponto focal imediato sem poluir a tela.
3. **Grades regulares usam `Clutter.GridLayout` homogêneo** (`column_homogeneous: true`) — nunca tente alinhar colunas de calendário ou tabelas com espaçamentos soltos em `St.BoxLayout`.
4. **Blocos opcionais colapsam sem deixar buraco** — o mini-player MPRIS no Overview fica `visible: false` quando não há mídia, e a coluna direita acompanha a altura naturalmente.

---

## 4. Tipografia e Microcopy

| Estilo | Tamanho | Peso | Uso |
|---|---|---|---|
| **Hero numérico** | `32px` | `800` | Relógio digital no Overview |
| **Display compacto** | `18px` | `800` | Temperatura atual, título de seção grande |
| **Título de card / vazio** | `14px` | `700` | `Tudo em dia`, cabeçalho de mês (`Dezembro 2026`) |
| **Corpo / controles** | `12px`–`12.5px` | `600`–`700` | Dias do calendário, título de música, `Limpar tudo` |
| **Legendas / abas** | `11px`–`11.5px` | `500`–`600` | Labels da tab bar, artista, subtítulos, dias da semana |

### Boas práticas de texto
- **Português brasileiro natural e conciso**: prefira *"Tudo em dia"* + *"Nenhuma notificação por enquanto"* em vez de mensagens secas ou traduzidas literalmente.
- **Sem zeros à esquerda em datas**: `1`, `2`, `15` (mais limpo visualmente na grade de 7 colunas) — mantenha zeros à esquerda apenas em relógios (`09:05`).
- **Elipse obrigatória em texto dinâmico**: qualquer título de faixa, artista, cidade ou item de clipboard deve configurar `label.clutter_text.ellipsize = Pango.EllipsizeMode.END`.

---

## 5. Catálogo de Componentes (com Exemplos)

### 5.1 Card Bento + Tint Dinâmico

```js
// Estrutura base
this._card = new St.BoxLayout({
    orientation: Clutter.Orientation.VERTICAL,
    style_class: 'bi-ov-cal-card',
    x_expand: true,
});

// Aplicação reativa da paleta OKLCH
applyPalette(palette) {
    const cardBg = hexToRgbaCss(palette.card, palette.light ? 0.88 : 0.72);
    const cardBorder = hexToRgbaCss(palette.fg, palette.light ? 0.09 : 0.08);
    this._card.set_style(`background-color: ${cardBg}; border: 1px solid ${cardBorder};`);
}
```

### 5.2 Estado Vazio (Empty State)
Nunca deixe o placeholder padrão do GNOME (ícone gigante cinza com borda quadrada). Use o trio **badge circular com tint + título + subtítulo**:

```js
this._emptyBadge = new St.Bin({
    style_class: 'bi-ov-empty-badge', // 48x48, border-radius: 999px
    x_align: Clutter.ActorAlign.CENTER,
    y_align: Clutter.ActorAlign.CENTER,
    child: new St.Icon({
        icon_name: 'object-select-symbolic', // ou 'notifications-disabled-symbolic' em DND
        icon_size: 22,
    }),
});
```

### 5.3 Pílula Tonal de Ação + Botão Circular Secundário
Ideal para rodapés de cards (ex.: `Limpar tudo` + toggle circular de `Não perturbe`):

```css
.bi-ov-clear-pill {
    height: 36px;
    border-radius: 18px; /* sempre height / 2 */
    padding: 0 16px;
    font-size: 12px;
    font-weight: 700;
}

.bi-ov-dnd-btn {
    width: 36px;
    height: 36px;
    border-radius: 18px;
}
```

### 5.4 Barra de Abas com Pílula Deslizante (Material 3)
Em vez de ligar/desligar o background de cada aba individualmente, renderize **um único indicador** (`.bi-tab-indicator`) numa camada `Clutter.FixedLayout` atrás da barra de abas e anime `(x, y, width, height)` até a pílula da aba alvo.

```js
this._tabBarWrap = new St.Widget({
    layout_manager: new Clutter.BinLayout(),
    x_expand: true,
});
this._tabIndicatorLayer = new St.Widget({
    layout_manager: new Clutter.FixedLayout(),
    x_expand: true,
    y_expand: true,
    x_align: Clutter.ActorAlign.FILL,
    y_align: Clutter.ActorAlign.FILL,
    reactive: false,
});
```

### 5.5 Modais Centrais (`ModalDialog`)
Para utilitários acionados por atalho global (como `Nandomo Clipboard` em `Super+V`):
- Centralizados na tela com backdrop sutil e fechamento por `Esc` ou clique fora.
- Sempre abrem na aba principal de trabalho (ex.: *Histórico*).
- Barra de busca no topo + abas em pílula + rodapé discreto indicando atalhos (`Super+V · Esc`).

---

## 6. Motion & Animações

### Durações e curvas canônicas

| Movimento | Duração | Curva Clutter | Uso |
|---|---|---|---|
| **Entrada / Deslizamento principal** | `230ms` | `EASE_OUT_CUBIC` | Pílula da aba, conteúdo entrando, morph de altura |
| **Saída / Fade out** | `150ms` | `EASE_OUT_QUAD` | Conteúdo saindo (mais rápido que a entrada para nunca "sujar" o frame) |
| **Micro-interação CSS** | `160ms`–`180ms` | CSS `transition-duration` | Hover de botões, troca de cor de ícone/label |

### Transição de abas em 3 eixos sincronizados
Implementada em [island.js](../extension/bocchi-island@is-suzart/island.js):
1. **Pílula deslizante**: desliza horizontalmente até o ícone da aba selecionada.
2. **Slide direcional + crossfade**: calcula a direção (`nextIdx >= prevIdx ? +1 : -1`), entra com `translation_x: dir * 32 → 0` e `opacity: 0 → 255`, enquanto a aba anterior sai em `-dir * 26` e `opacity → 0`, tudo dentro de um container com `clip_to_allocation: true`.
3. **Morph suave de altura**: trava `stage.height = fromHeight`, mede `nextActor.get_preferred_height(stageWidth)`, anima até `toHeight` e libera de volta para `height = -1` no `onStopped`.

### Regras obrigatórias de segurança em animações
- **Contador de geração (`this._animGen`)**: incremente antes de cada transição e valide `if (this._animGen === gen)` em todos os `onStopped` / `onComplete`. Assim cliques rápidos (`Overview → Media → Weather → Settings`) nunca deixam duas abas visíveis nem travam a altura.
- **Limpeza prévia**: sempre chame `remove_all_transitions()` nos atores envolvidos antes de iniciar uma nova animação ou ao fechar o popup.
- **Acessibilidade**: sempre respeite `St.Settings.get().enable_animations`. Quando desativado, pule direto para o estado final sem easing.

---

## 7. Armadilhas e Boas Práticas no GNOME Shell 51

Lições práticas validadas diretamente em testes headless no GNOME Shell 51 (Mutter / St / Clutter):

1. **Artefato interno (9-slice) em pílulas largas com borda no `St.ThemeNode`**
   - *Problema:* combinar `border-radius: 999px` + `border: 1px solid` + `background-color` com alpha baixo (`< 0.10`) em um `St.Button` largo gera uma emenda vertical visível entre os cantos rasterizados em Cairo e o miolo Cogl.
   - *Solução:* use `border-radius` igual a `height / 2` e prefira preenchimento tonal **sem borda** (`border: none`) em pílulas largas.

2. **`St.Widget` sem `layout_manager` não aloca filhos**
   - *Problema:* criar `new St.Widget()` para posicionar filhos com `set_position`/`set_size` deixa o filho com alocação vazia (`0×0`), tornando-o invisível.
   - *Solução:* sempre informe `layout_manager: new Clutter.FixedLayout()` (para posicionamento absoluto) ou `new Clutter.BinLayout()` (para empilhamento).

3. **Medição de posição relativa sem `NaN`**
   - *Problema:* `apply_relative_transform_to_point` pode retornar `NaN` antes da primeira alocação de cena ou durante abertura de `PopupMenu`.
   - *Solução:* caminhe pela cadeia de pais somando `get_allocation_box().get_x()/get_y()` até o container comum (como em `_measureTabPill` no [island.js](../extension/bocchi-island@is-suzart/island.js)).

4. **Reaproveitamento reversível de widgets nativos do GNOME**
   - Ao integrar widgets do Shell (como `dateMenu._messageList`), salve o pai original (`_origMsgParent`), o índice (`_origMsgIndex`) e a visibilidade original dos controles, e restaure **tudo** em `destroy()`. A desativação da extensão nunca pode deixar o `dateMenu` quebrado.

5. **Zero vazamento no `destroy()`**
   - Toda extensão/view deve limpar no `destroy()`: sinais GObject/GSettings, `GLib.Source.remove()` de timers e `idle_add`, `Gio.FileMonitor.cancel()`, transições Clutter e filhos temporários adicionados ao painel.

6. **Ícones simbólicos Adwaita**
   - Nem todo nome simbólico legado renderiza igual no tema Adwaita/Papirus (ex.: `emblem-ok-symbolic` pode cair em fallback quadrado). Prefira ícones simbólicos padrão verificados (`object-select-symbolic`, `notifications-disabled-symbolic`, `view-grid-symbolic`, `weather-clear-symbolic`) e valide visualmente.

7. **Testes visuais em GNOME Shell headless**
   - Antes de finalizar mudanças de UI em extensões, valide sintaxe (`node --check`), ciclo completo `Enable → interação → Disable` sem warnings críticos e inspecione screenshots reais em uma sessão isolada (`dbus-run-session -- gnome-shell --headless --virtual-monitor 1440x900`).

---

## 8. Checklist para Novas Telas e Componentes

- [ ] Usa exclusivamente tokens dinâmicos de `PaletteWatcher` (zero hex hardcoded fora de fallbacks)?
- [ ] Funciona e mantém contraste legível em **Dark**, **OLED** e **Light**?
- [ ] Segue a escala de `border-radius` (`18 / 16 / 13 / 10`), `spacing: 10px` entre cards e pílulas largas com `height / 2` e `border: none`?
- [ ] Possui apenas 1 ponto focal com tint de acento por tela?
- [ ] Textos dinâmicos usam `ellipsize: END` e microcopy limpo em pt-BR?
- [ ] Transições usam `_animGen`, `remove_all_transitions()` e respeitam `enable_animations`?
- [ ] `destroy()` desconecta todos os sinais, timers, monitores e restaura widgets nativos do GNOME?
- [ ] Testado com `node --check` e ciclo `Enable → Disable` no GNOME Shell 51?

## Nomes dos aplicativos

Os aplicativos da família Bocchi usam nomes de personagens de Bocchi the Rock!.
O Island continua sendo a referência visual do Bento.

- **Ryo** é o editor de notas, anteriormente chamado Bocchi Notes.
- **Hitori** é o leitor de arquivos.

O Ryo preserva os identificadores `bocchi-notes` e `com.bocchi.Notes` para
manter compatibilidade com notas salvas, atalhos e instalações existentes.
