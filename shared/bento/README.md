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
