# Bocchi Bento

O Overview do Bocchi Island é a referência visual dos componentes. O primeiro
conjunto contém o card, a pílula tonal e o botão circular. Espaçamento interno,
conteúdo e comportamento pertencem ao trecho da interface que usa o componente.

## Barra de reprodução

`components/shell/playbackBar.js` recebe a duração e a posição em microssegundos,
o estado da faixa, a disponibilidade de busca e um callback de confirmação.
O desenho Cairo vem do Island. A entrada usa o controle deslizante do GNOME
Shell para clique, arraste, teclado e acessibilidade. Durante o arraste o
componente mostra uma prévia e só solicita a busca ao soltar. Uma troca de
faixa cancela a busca pendente. O Island fornece os dados e continua sendo
responsável por MPRIS.

## Indicador de abas

O indicador tem adaptadores para St, GTK4 em Rust e Libadwaita em Python.
Eles recebem a aba selecionada e movem uma única pílula atrás da faixa de
abas, deixando a navegação e o conteúdo a cargo de cada app. O tempo de
animação vem de `components/motion.rs` e segue o Overview do Island.

## Listas de navegação

`components/bocchi_grouped_list.py` oferece `GroupedList` e `ListGroup` para
aplicativos GTK4 em Python. Crie cada grupo com um título e use
`add_destination(título, descrição, ícone, callback)` para adicionar linhas
acionáveis por mouse ou teclado. Passe os grupos a `GroupedList.add_column`
na ordem de leitura. As colunas empilham em janelas estreitas. O componente
usa a paleta semântica do app pelo CSS GTK4 compartilhado.

`BentoPreferencesGroup` recebe linhas nativas do Libadwaita, como
`Adw.SwitchRow`, `Adw.ComboRow` e `Adw.ExpanderRow`. Para resultados
selecionáveis em uma `Gtk.ListBox`, use `bocchi-card` e `bocchi-results-list`.

## Vidro fosco e recorte arredondado (GNOME Shell)

- `components/shell/roundedClip.js` (`RoundedClipEffect`): efeito GLSL SDF para recorte arredondado anti-aliased em atores Clutter (onde `border-radius` do St não recorta filhos nem efeitos).
- `components/shell/glassSurface.js` (`GlassSurface`): camada de vidro fosco em tempo real (`Clutter.Clone` de `global.window_group` + `Shell.BlurEffect` em modo `ACTOR` + `RoundedClipEffect`), respeitando `surface` (`glass` / `oled` / `solid`), polaridade e alto contraste, sem vazamento quadrado nos cantos. Usada pelo Nandomo Clipboard e pelo Wallpaper Carousel.
- `components/shell/roundedMedia.js` (`createRoundedMediaFrame` / `applyRoundedMediaClip`): recorta miniaturas, capas e cards de imagem respeitando o `border-radius` e a borda do container pai (inclusive sob transformações `skew`).
- `components/shell/tactile.js` (`bindTactileButton` / `animateSwap`): micro-animação tátil de hover/press (`scale`) para botões St e transição suave direcional (`slide + fade`) para trocas de modo ou lista (Clima Diário/Por hora, Sistema CPU/RAM).

## Atualização dos componentes

O código Rust em `components/generate.rs` define as medidas observadas no
Island, gera o CSS para GTK4 e St e exporta a duração da animação para GJS e
Python. O Island usa as classes geradas no Overview e as receitas de cor de `shared/palette.js`. Tweaks e Notes consomem o mesmo
CSS GTK4 com as classes `bocchi-card`, `bocchi-pill-tonal` e
`bocchi-circle-btn`. Cada app GTK publica as cores semânticas `bento_card`,
`bento_control`, `bento_fg`, `bento_accent` e `bento_action`, e aplica
`bocchi-bento-light` no tema claro.

Para mudar uma medida, confira primeiro o resultado no Island. Na raiz do
repositório, regenere e confira os arquivos versionados:

```sh
build_dir=$(mktemp -d)
rustc --edition 2024 shared/bento/components/generate.rs -o "$build_dir/bento"
"$build_dir/bento"
"$build_dir/bento" --check
./scripts/sync-shared.sh
```

O instalador inclui o CSS pronto. O Tweaks continua executando em Python/GTK4
e as extensões em GJS/St. O Notes e o gerador são escritos em Rust.

## Proporções da dock

A dock usa uma superfície contínua. O modo de mídia embutida é compacto,
com capa e play/pause, e mostra título e artista por hover ou foco. O modo
cápsula mantém os detalhes expandidos. No Tweaks, tamanho dos ícones,
respiro interno, espaço entre apps e distância da borda acompanham
GSettings em tempo real. As métricas ficam em `modules/dock/layout.js`,
e o widget de mídia em `modules/dock/mediaWidget.js` do Bocchi Box.
