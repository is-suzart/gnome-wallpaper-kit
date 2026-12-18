# Ryo

Editor local para GNOME 51, escrito em Rust com GTK4 (4.10+).
Para instalar, rode `./notes/install.sh` na raiz do Bocchi Tweaks. São necessários
Rust/Cargo, GTK4 (incluindo os arquivos de desenvolvimento), `gnome-extensions`
e Python com PyGObject. Se for a primeira instalação da extensão, o GNOME pode
precisar de um novo login para registrar o atalho.

- **Super+Shift+N** abre ou recolhe o painel lateral. Altere o atalho na engrenagem.
- **Abrir em janela** continua na mesma nota, com a seleção e o cursor atuais.
- **Ctrl+T**, **Ctrl+W** e **Ctrl+Shift+T** criam, fecham e recuperam abas.
- **Ctrl+B** e **Ctrl+I** formatam a seleção ou o próximo texto digitado.
  Notas novas começam em **12 pt**. Dê um duplo clique para renomear a aba.
- Use os botões de lista, **Ctrl+Shift+L** para marcadores ou **Ctrl+Shift+J**
  para tarefas. **Enter** continua a lista ou encerra um item vazio. Clique na
  caixa ou use **Ctrl+Enter** para marcar ou desmarcar uma tarefa.
- **Salvar em arquivo…** no menu ou **Ctrl+Shift+S** escolhe o destino.
  **Ctrl+S** usa o destino lembrado pela aba. A formatação
  continua guardada no rascunho local.
- **Esc** fecha o painel e salva as alterações que ainda estão pendentes.

As notas, a formatação e a sessão ficam em
`${XDG_DATA_HOME:-~/.local/share}/bocchi-notes/session.json`. Abas fechadas com
texto ficam recuperáveis. O arquivo é substituído atomicamente após uma breve
pausa na digitação. Um arquivo inválido é preservado e a sessão abre bloqueada
para edição até ele ser recuperado.

## Código

`model.rs` representa notas, estilos e abas sem depender do GTK.
`storage.rs` lê, versiona e grava os dados. A interface fica em `ui/`, e
a extensão em `extension/bocchi-notes@is-suzart/` registra o atalho e posiciona
o mesmo editor GTK na lateral. Os arquivos de código próprio têm no máximo
200 linhas. O `Cargo.lock` é gerado pelo Cargo.

```sh
cargo fmt --manifest-path notes/Cargo.toml --check
cargo clippy --locked --manifest-path notes/Cargo.toml -- -D warnings
```
