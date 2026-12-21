# Bocchi Tweaks · navegação e ajustes

**Proposta de UX.** O Bocchi Tweaks pode reunir os ajustes finos da sessão e
servir como ponto de entrada para as Configurações do GNOME. A aplicação
continua a usar os componentes e a paleta do Bocchi Material.

- [Plano para substituir as Configurações do GNOME](BOCCHI_TWEAKS_SYSTEM_ROADMAP.md)

## Organização da janela

A barra lateral substitui as abas horizontais do cabeçalho. O cabeçalho mantém
a identidade do app e uma busca acessível a partir de qualquer página. Em uma
janela estreita, o seletor de páginas mantém os mesmos grupos e rótulos.

| Área | Páginas e destino |
| --- | --- |
| Personalização | **Aparência** reúne cores, temas e painel. **Fontes** reúne tipografia e escala do texto. **Janelas** reúne moldura, botões e comportamento. **Carrossel** reúne wallpapers, favoritos e tela de login. |
| Bocchi Box | **Módulos** reúne recursos do Shell e seus atalhos. **Integrações** reúne os apps que acompanham a paleta. |
| Sistema | Reúne Tela, Som, Energia, Teclado, Mouse e touchpad, Notificações, Wi-Fi e Bluetooth. |
| Meu perfil | Fica no fim da navegação. O avatar do menu rápido continua a levar à página da conta. |

## Busca e fluxos

- **Buscar um ajuste.** A busca aceita palavras do rótulo e sinônimos. Digitar
  `escala` encontra **Escala do texto** em Fontes e **Monitores** em Sistema.
  Um resultado interno abre a página e destaca o controle. Um
  resultado externo identifica o GNOME e abre o painel de destino. A busca
  deve funcionar por teclado, com `Ctrl+K`, setas, `Enter` e `Esc`.
- **Ajustar fontes.** A página oferece fontes de interface, documentos e
  código, além da escala do texto. A prévia mostra a mudança durante a edição.
  **Restaurar padrões** afeta os ajustes dessa página.
- **Ajustar janelas.** A moldura da janela ativa mostra as opções **Contorno**,
  **Sombra suave** e **Sem moldura**. A espessura aparece ao selecionar
  **Contorno**. Os controles de comportamento incluem centralizar novas
  janelas, anexar diálogos e escolher a ação de duplo clique no título.
- **Abrir um painel do GNOME.** A seção Sistema usa o nome do painel e o ícone
  de saída. Por exemplo, **Adicionar uma rede** abre as opções de Wi-Fi do GNOME.

## Implementação em etapas

1. **Fontes e Janelas.** Construir os dois painéis com os componentes existentes
   e extrair sua lógica de `bin/bocchi-tweaks` conforme forem implementados.
   Cada controle lê o valor atual, acompanha alterações feitas fora do Bocchi
   e restaura somente as chaves do seu grupo. O encaixe de janelas precisa
   respeitar a configuração do Tiling Shell.
2. **Navegação, busca e Sistema.** Dar a cada página uma rota estável para
   `bocchi-tweaks --tab <página>` e reaproveitar a instância aberta. Registrar
   cada resultado com seu painel, termos de busca e controle ou destino.
   Abas existentes, como Cores e Apps, devem continuar acessíveis pelos
   atalhos que já as abrem.
3. **Evoluir pelo uso.** Incorporar controles do GNOME diretamente ao Bocchi
   quando houver ganho claro de uso. Os ajustes avançados continuam acessíveis
   dentro do painel correspondente em Sistema.

Para validar a navegação, testar a busca de teclado, a ida direta ao ajuste,
a abertura de um painel externo, a volta ao Bocchi com a página em que o
usuário estava e a navegação em uma janela estreita. Testar também a
restauração dos padrões e as alterações externas nas chaves exibidas.

## Protótipos

Abra os arquivos em um navegador a partir do checkout. As interações são
simuladas.

- [Navegação, busca e páginas do Bocchi Tweaks](previews/bocchi-tweaks-navegacao.html)
- [Alternativas de moldura de janela](previews/molduras-bocchi.html)

## Progresso da implementação

A página **Fontes** já oferece os três papéis de fonte, tamanho e escala do
texto, prévia e restauração limitada às quatro chaves da página. Ela acompanha
alterações externas em GSettings. Abra com `bocchi-tweaks --tab fonts` ou
`--tab fontes`. Os módulos em `app/fonts_*.py` separam persistência, prévia
e interface, com menos de 200 linhas em cada arquivo.

A página **Janelas** reúne moldura, espessura do contorno, estilo e posição
dos botões — controles extraídos de Aparência para `app/window_frame_controls.py`,
sem duplicação — e o comportamento em `org.gnome.mutter`
(`center-new-windows`, `attach-modal-dialogs`) e
`org.gnome.desktop.wm.preferences` (`action-double-click-titlebar`). Cada chave
lê o schema antes de usar, fica somente leitura quando indisponível ou não
gravável, acompanha alterações externas e **Restaurar padrões** afeta apenas o
grupo da página. Nenhuma chave de encaixe é escrita: o Tiling Shell continua
dono do tiling.

A **navegação lateral** agrupada (Personalização, Bocchi Box, Sistema e Meu
perfil no fim) substitui as abas. Em janela estreita, um seletor mantém os
mesmos grupos e rótulos, com `Adw.OverlaySplitView` quando disponível e
um breakpoint de largura no Libadwaita. Início e Cores permanecem acessíveis
na navegação para preservar os fluxos existentes. As rotas antigas continuam
valendo por alias: `bocchi-tweaks --tab cores|apps|perfil|home|fontes|janelas`.

A **busca global** (`Ctrl+K`, setas, `Enter`, `Esc`) indexa páginas, controles
e painéis do GNOME, com sinônimos normalizados sem acento. Um resultado interno
abre a página, destaca e rola até o controle; um resultado externo identifica o
GNOME e abre o painel real com `gnome-control-center`. `escala` encontra
**Escala do texto** (Fontes) e **Monitores** (Sistema).

Em **Sistema**, Tela mostra os monitores detectados e permite ajustar a Luz
noturna. Som controla o dispositivo, o volume e o mudo da entrada e da saída.
Energia oferece os perfis disponíveis, opções de economia e suspensão automática.

**Teclado** cobre repetição, cursor piscante e NumLock. Também permite adicionar,
remover e reordenar leiautes XKB e editar atalhos globais e personalizados.
**Mouse e touchpad**
reúne velocidade, botão primário, cliques e rolagem. **Notificações** oferece
Não perturbe, opções da tela bloqueada e preferências dos aplicativos que já
enviaram notificações. **Wi-Fi** controla o rádio, lista redes próximas e
conecta ou desconecta perfis salvos. **Bluetooth** controla os adaptadores e
conecta ou desconecta dispositivos pareados.

O atalho externo de Teclado continua disponível durante os testes. A configuração
avançada de monitores, a adição de redes Wi-Fi e o pareamento de novos
dispositivos continuam acessíveis nas
Configurações do GNOME. Som usa `pactl`, Wi-Fi usa o NetworkManager e Bluetooth
usa o BlueZ. Os componentes de preferências usados pelos painéis GTK em Python
ficam em `shared/bento/components/bocchi_settings.py`.

Cards, grades e controles lado a lado se reorganizam conforme o espaço
disponível. Em Cores, os horários de dia e noite podem ocupar linhas
separadas. O cabeçalho mantém os botões da janela ao exibir o seletor de páginas.

A restauração de Janelas inclui moldura e botões. As alterações externas do
layout de botões e do arquivo de estilo são acompanhadas, inclusive após
substituições atômicas do arquivo. Valores locais pendentes são preservados.

### Verificação

Os testes em memória cobrem restauração limitada ao grupo, preservação do
encaixe, padrões do schema, aliases e alterações atômicas do estilo.
Execute `GSETTINGS_BACKEND=memory python3 -m unittest discover -s tests -v`.
No GNOME isolado foram verificados navegação estreita e larga, busca com
teclado, rolagem e destaque do controle, alterações externas, reutilização
da janela.
