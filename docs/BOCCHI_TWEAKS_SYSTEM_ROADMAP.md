# Plano para substituir as Configurações do GNOME

O objetivo é concluir os ajustes no Bocchi Tweaks sem abrir
`gnome-control-center`. O Tweaks usa GSettings e os serviços que já controlam
a sessão e o sistema. Valores, segredos e permissões continuam sob a gestão
desses serviços.

O inventário cobre os 22 painéis retornados por `gnome-control-center --list`
no GNOME 51.2.1 do ambiente de desenvolvimento. Cada linha distingue o que já
funciona do que falta entregar e validar.

## 1. Fechar os quatro atalhos externos de Sistema

As entregas abaixo seguem a ordem proposta. Cada uma pode sair separadamente.

| Ordem | Recurso | Já funciona no Tweaks | Próxima entrega e critério de conclusão |
| --- | --- | --- | --- |
| 1 | Leiautes do teclado | Adição, remoção e reordenação de leiautes XKB validadas em GNOME Wayland isolado | Validar a troca pelo indicador do Shell e a persistência após novo login. A inclusão de métodos IBus ainda usa o painel do GNOME. |
| 2 | Atalhos do teclado | Editor de atalhos globais e personalizados, com verificação de conflitos e restauração individual. A captura foi validada em GNOME Wayland isolado | Testar o uso cotidiano e manter o atalho externo de Teclado durante a avaliação. Retirá-lo quando os fluxos suportados de leiautes e atalhos estiverem cobertos. |
| 3 | Wi-Fi pessoal | Rádio, busca, redes próximas e conexão a perfis salvos | Conectar a uma rede nova aberta, protegida por WPA pessoal ou oculta. Usar os perfis e o armazenamento de segredos do sistema. Validar senha incorreta, cancelamento e reconexão após reiniciar. |
| 4 | Wi-Fi avançado | Ações sobre perfis disponíveis | Editar e esquecer perfis, cobrir autenticação empresarial com validação de certificado e testar credenciais ausentes e cancelamento. Retirar o atalho externo de Wi-Fi quando esses fluxos funcionarem. |
| 5 | Bluetooth | Ativar adaptador e conectar ou desconectar dispositivos pareados | Descobrir, parear e esquecer dispositivos. Validar PIN ou confirmação, cancelamento e reconexão de fone, controle e teclado. Retirar o atalho externo após esses testes. |
| 6 | Tela | Inventário de monitores, resolução e escala atuais, Luz noturna | Editar monitor principal, disposição, resolução, frequência, escala e espelhamento. Aplicar temporariamente e reverter se o usuário cancelar ou o prazo expirar. Validar com dois monitores e desconexão durante a confirmação. Expor HDR e VRR conforme a capacidade reportada e retirar o atalho externo para as configurações cobertas. |

Os pontos de integração para as três áreas são o cliente do NetworkManager,
a interface de pareamento do BlueZ e a configuração temporária do Mutter.
[NetworkManager](https://networkmanager.dev/docs/libnm/latest/NMClient.html),
[BlueZ](https://bluez.readthedocs.io/en/latest/agent-api/),
[Mutter DisplayConfig](https://browse.dgit.debian.org/mutter.git/tree/data/dbus-interfaces/org.gnome.Mutter.DisplayConfig.xml)

## 2. Completar o uso diário

Começar por Som e Energia. Os demais ajustes entram nas áreas que o Tweaks já
agrupa por tarefa.

| Recurso | Já funciona no Tweaks | Próxima entrega e critério de conclusão |
| --- | --- | --- |
| Som | Entrada e saída padrão, volume e mudo | Adicionar perfis, portas e teste de saída. Integrar o mixer por app do Bocchi Audio. Validar troca entre USB, HDMI e Bluetooth durante a reprodução. |
| Energia | Perfis, economia e suspensão automática | Adicionar tempo para apagar a tela, brilho quando suportado e opções do botão de energia e da tampa disponíveis. Validar tomada, bateria e retomada após suspensão. |
| Mouse e touchpad | Botão primário, velocidade, aceleração, cliques e rolagem | Mostrar opções de acordo com as capacidades do hardware e acrescentar teste de clique e rolagem. Validar com cada dispositivo presente e ausente. |
| Notificações | Não perturbe, tela bloqueada e preferências por app registrado | Cobrir apps que ainda não enviaram notificações quando houver identidade desktop. Validar habilitação, som e banners por app, além da ocultação de detalhes na tela bloqueada. |
| Aparência e plano de fundo | Carrossel, paleta, modo claro ou escuro e tema | Conferir seleção, remoção e reaplicação de fundos. Validar troca pelo Carrossel e após novo login, com configurações da sessão e do GDM independentes. |
| Multitarefa | Comportamento básico de janelas e integração com Tiling Shell | Adicionar áreas de trabalho fixas ou dinâmicas, política de monitores e canto ativo. Verificar que a alteração preserva os ajustes de encaixe. |
| Busca do GNOME | A busca do Tweaks encontra controles e destinos | Adicionar controles dos provedores da busca do Overview. Validar habilitação e ordenação no próprio Overview. |
| Acessibilidade | Fontes, escala de texto e cursor piscante | Adicionar alto contraste, redução de animações, leitor de tela, zoom e teclado na tela. Validar navegação por teclado e leitor de tela antes de ampliar para áudio e apontamento assistivo. |
| Bem-estar digital | Painel próprio pendente | Migrar relatório de tempo de tela, lembretes e limites disponíveis. Validar início e fim da sessão, pausas e desativação. |

## 3. Administração e hardware especializado

Cada painel depende das capacidades do serviço e do hardware correspondentes.
O serviço responsável apresenta a autorização normal do sistema.

| Recurso | Já funciona no Tweaks | Primeira entrega e critério de conclusão |
| --- | --- | --- |
| Rede cabeada, DNS e VPN | Wi-Fi já usa o NetworkManager | Mostrar conexão ativa e editar perfis cabeados, IP e DNS. Em seguida, importar e ativar perfis VPN suportados. Testar cancelamento e recuperação quando um perfil novo falha. |
| Rede móvel | Painel próprio pendente | Detectar modem, mostrar estado e configurar conexão e APN. Validar em hardware real. [ModemManager](https://www.freedesktop.org/software/ModemManager/doc/latest/ModemManager/) |
| Sistema e usuários | Meu perfil edita o nome e a foto | Entregar informações do sistema e gestão de usuários em etapas. Testar conta comum e administrativa, cancelamento e erro de permissão. |
| Data, hora, região e idioma | Painel próprio pendente | Adicionar fuso, hora automática, formatos e idioma. Validar sincronização de hora e identificar as preferências que entram em vigor em novo login. [Data e hora no systemd](https://www.freedesktop.org/software/systemd/man/latest/org.freedesktop.timedate1.html) |
| Aplicativos | Integrações gerenciam a aplicação da paleta | Adicionar aplicativos padrão e permissões suportadas. Validar abertura de arquivo e link, mudança de associação e persistência das permissões. |
| Privacidade | Notificações já têm política para a tela bloqueada | Adicionar bloqueio, localização, câmera e microfone, além das opções de histórico e lixeira da sessão. Validar bloqueio e desbloqueio e conferir as permissões no serviço correspondente. |
| Compartilhamento e área de trabalho remota | Painéis próprios pendentes | Expor estados e controles dos serviços suportados, incluindo as interfaces em que podem operar. Testar habilitação, desativação e escolhas persistentes em redes distintas. |
| Impressoras | Painel próprio pendente | Listar e adicionar impressoras, escolher a padrão e mostrar a fila. Validar página de teste, cancelamento de trabalho e impressora desconectada. |
| Cor | Luz noturna fica em Tela | Listar dispositivos, atribuir perfis ICC e validar alteração e restauração em monitor compatível. |
| Wacom | Mouse e touchpad têm painel próprio | Detectar tablet e configurar área e botões. Testar o mapeamento com um dispositivo suportado. |
| Contas on-line | Meu perfil cuida da conta local | Listar contas e integrar criação e remoção pelo fluxo de autorização do provedor via GNOME Online Accounts. Validar login, cancelamento e revogação. |

## Quando retirar um atalho externo

1. O ajuste abre pela página e pelo `Ctrl+K`, acompanha alterações externas e
   preserva as configurações existentes ao atualizar o Tweaks.
2. Os testes cobrem sucesso, cancelamento, falha, serviço indisponível e acesso
   somente leitura quando aplicável. Operações de hardware passam também no
   dispositivo real.
3. O fluxo passa com `gnome-control-center` indisponível. Retirar o resultado
   de busca e o atalho externo quando os fluxos correspondentes passarem.
   Documentar dependências opcionais e exceções de hardware.

O marco de uso diário é concluir as seções 1 e 2. A seção 3 define a cobertura
administrativa para o GNOME de referência. **Teclado** está em avaliação.
A próxima entrega proposta é **Wi-Fi pessoal**.
