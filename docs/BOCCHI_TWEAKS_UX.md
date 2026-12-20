# Bocchi Tweaks · navegação e ajustes

**Proposta de UX.** O Bocchi Tweaks pode reunir os ajustes finos da sessão e
servir como ponto de entrada para as Configurações do GNOME. A aplicação
continua a usar os componentes e a paleta do Bocchi Material.

## Organização da janela

A barra lateral substitui as abas horizontais do cabeçalho. O cabeçalho mantém
a identidade do app e uma busca acessível a partir de qualquer página. Em uma
janela estreita, o seletor de páginas mantém os mesmos grupos e rótulos.

| Área | Páginas e destino |
| --- | --- |
| Personalização | **Aparência** reúne cores, temas e painel. **Fontes** reúne tipografia e escala do texto. **Janelas** reúne moldura, botões e comportamento. **Carrossel** reúne wallpapers, favoritos e tela de login. |
| Bocchi Box | **Módulos** reúne recursos do Shell e seus atalhos. **Integrações** reúne os apps que acompanham a paleta. |
| Sistema | Abre painéis das Configurações do GNOME, como Tela, Som, Energia, Teclado, Mouse, Notificações, Wi-Fi e Bluetooth. |
| Meu perfil | Fica no fim da navegação. O avatar do menu rápido continua a levar à página da conta. |

## Busca e fluxos

- **Buscar um ajuste.** A busca aceita palavras do rótulo e sinônimos. Digitar
  `escala` mostra **Escala do texto**, em Fontes, e **Tela**, nas Configurações
  do GNOME. Um resultado interno abre a página e destaca o controle. Um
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
  de saída. Por exemplo, **Luz noturna** leva a **Tela**. O botão abre o destino
  na hora. O diálogo do protótipo apenas representa essa passagem.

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
   quando houver ganho claro de uso. Acesso a rede, contas e monitores
   continua nos painéis correspondentes do GNOME nesta proposta.

Para validar a navegação, testar a busca de teclado, a ida direta ao ajuste,
a abertura de um painel externo, a volta ao Bocchi com a página em que o
usuário estava e a navegação em uma janela estreita. Testar também a
restauração dos padrões e as alterações externas nas chaves exibidas.

## Protótipos

Abra os arquivos em um navegador a partir do checkout. As interações são
simuladas.

- [Navegação, busca e páginas do Bocchi Tweaks](previews/bocchi-tweaks-navegacao.html)
- [Alternativas de moldura de janela](previews/molduras-bocchi.html)
