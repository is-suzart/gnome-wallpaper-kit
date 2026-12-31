# Bocchi Greeter — Bocchi Halo (Implementado)

**Status:** Implementado e validado em produção com `greetd` + `labwc` + `gtk4-layer-shell` + `linux-wallpaperengine` (60 FPS em GPU nativa) + auto-unlock do GNOME Keyring (`pam_gnome_keyring.so`).

### Direção Final Implementada: **Bocchi Halo**
Evoluindo a exploração inicial (`Zen Glass`), a direção final adotada foi **Bocchi Halo** (inspirada no *Chrome Halo* do Mandara Shell):
- **Curtain (Cena Limpa):** relógio monumental leve, data/clima do Bocchi Island e cena do Wallpaper Engine 100% livre. Digitar qualquer tecla já acorda a tela de login capturando a primeira letra.
- **Tela de Login (Split Editorial + Halo Bento):** à esquerda, tipografia editorial diretamente sobre o wallpaper (sem caixa) + pílulas de sessão e cena limpa; à direita, card Glass Bento usinado com **anel holográfico OKLCH rotativo (60 FPS PyCairo)**, **ondas concêntricas a cada tecla**, **orbes de senha OKLCH com *spring-pop***, fade-out suave ao destravar (`140ms`) e barra de energia via `systemd-logind`.
- **Sincronização segura sem abrir `/home` (`0700`):** `bocchi-greeter-sync` espelha `palette.css`, `style.json`, `weather.json`, avatar, fallback estático, `assets/` e a cena ativa do Workshop em `/var/lib/bocchi-greeter/` via **Btrfs reflink** (0 byte extra), disparado automaticamente pelo `wallpaper-carousel-palette.service`.

### Comandos principais
- Preview seguro no desktop (sem mexer no GDM): `bocchi-greeter --demo --fullscreen`
- Sincronizar estado manualmente: `bocchi-greeter-sync`
- Aplicar em produção (`greetd` + `labwc` + backup automático do GDM): `sudo scripts/apply-bocchi-greeter.sh` (ou `pkexec`)
- Rollback instantâneo para o GDM (funciona até em TTY `Ctrl+Alt+F3`): `sudo ~/restore-gdm.sh` (ou `--now`)

---

## Histórico de Exploração (Conceito Inicial: Zen Glass)

- **Protótipo interativo:** abra [previews/bocchi-greeter.html](previews/bocchi-greeter.html) no navegador para testar os 3 layouts (`Zen Glass`, `Bento Island`, `Lateral Glass`), cenas animadas, paleta OKLCH e modos `Glass / OLED / Sólido`.

---

## 1. Direção Visual Escolhida: **Zen Glass**

Entre as três explorações avaliadas no protótipo, **Zen Glass** é a direção principal por equilibrar protagonismo total para a cena animada com a identidade Glass Bento:

| Estado | Comportamento visual |
| --- | --- |
| **Curtain (Tela de espera)** | A cena do Wallpaper Engine roda limpa em tela cheia (60 fps, sem blur). Apenas o relógio tipográfico grande (`54–84px`, `800`), uma pílula sutil de data + clima (`Dom, 20 dez · 26°C`) e uma dica flutuante discreta na base (`Clique ou aperte Enter para desbloquear`). |
| **Prompt de Senha (Unlock)** | Ao clicar ou pressionar qualquer tecla (`Enter` / `Espaço`), o fundo ganha um desfoque cinematográfico leve (`4px` — a cena continua viva atrás) e sobe uma **cápsula Glass Bento central** (`border-radius: 24px`, borda OKLCH `1px`, sombra profunda): avatar squircle (`16px`) com anel gradiente OKLCH, nome + sessão, campo de senha com foco OKLCH e botão de entrada sólido (`contrastOnHex`). |
| **Rodapé & Barra de Status** | No topo, duas pílulas Glass discretas: à esquerda, status da cena (`Starry Stage · 60 fps · GPU`); à direita, rede, layout de teclado e bateria. Na base (durante o prompt), pílula de seleção de sessão (`GNOME Wayland`) e popover de energia (`Suspender`, `Reiniciar`, `Desligar`). |
| **Voltar para a cena** | Pressionar `Esc` ou o botão `✕` recolhe o prompt de senha de volta para a Curtain limpa. |

### Alternativas documentadas no protótipo
- **B · Bento Island:** grade assimétrica de 3 cards (Login + Hero Relógio/Clima + controle vivo da cena do Wallpaper Engine). Boa opção caso se deseje trocar ou pausar cenas direto na tela de login.
- **C · Lateral Glass:** coluna vertical translúcida à esquerda (estilo Bocchi Dock / Ryo Sidebar), deixando mais de 70% da direita livre para wallpapers de personagem.

---

## 2. Consistência com o Bocchi Design System

- **Paleta dinâmica OKLCH compartilhada:** o greeter lê diretamente o estado publicado pelo serviço `wallpaper-carousel-palette.service` (ou cópia legível pelo usuário `greeter` em `/var/lib/bocchi-greeter/`): `palette.css` + `style.json`.
- **Superfícies unificadas:** respeita automaticamente o modo configurado no `Bocchi Tweaks` (`glass`, `oled`, `solid`) e a polaridade (`dark`, `light`, `oled`).
- **Tipografia & geometria:** segue `DESIGN_SYSTEM.md` (`border-radius` `24px` no card principal, `16px` no avatar e campos, `999px` em pílulas de status e botões circulares).
- **Avatar do usuário:** reutiliza o mesmo avatar configurado em `Meu perfil` (`AccountsService` / `bocchi_profile.py`).

---

## 3. Arquitetura Técnica Proposta (Wallpaper Engine nativo)

O GDM do GNOME Shell roda num sandbox restrito e não permite acoplar um processo OpenGL/Vulkan de fundo (`linux-wallpaperengine`) sobre o compositor de login — por isso hoje o `wallpaper-carousel` precisa capturar e sincronizar um frame estático para o GDM.

Para rodar o Wallpaper Engine ao vivo com suavidade real e zero gambiarra:

```text
systemd (greetd.service)
  └─ compositor Wayland leve (cage ou niri em modo greeter)
       ├─ Camada Background (wlr-layer-shell):
       │    linux-wallpaperengine --silent --fps 60 <cena-ativa>
       │    (fallback automático para imagem estática se GPU/cena falhar)
       └─ Camada Overlay (gtk4-layer-shell):
            bocchi-greeter (GTK 4 + Libadwaita + CSS dinâmico OKLCH)
              └─ comunica com greetd via IPC UNIX socket (GREETD_SOCK)
                   └─ inicia sessão escolhida (ex.: gnome-session / Wayland)
```

### Principais vantagens
1. **Wallpaper Engine 60 fps real no login** (GPU nativa, sem captura de frame por `xvfb-run` para o GDM).
2. **Acesso controlado aos assets:** um helper de sincronização (similar ao `install_gdm_sync` atual) expõe apenas o ponteiro da cena ativa, a paleta `palette.css`, `style.json` e o fallback estático em `/var/lib/bocchi-greeter/` com permissão somente leitura para o usuário `_greeter`/`greeter` (ou leitura segura da pasta de cenas do Workshop configurada).
3. **Resiliência e fallback seguro:**
   - Se `linux-wallpaperengine` sair com erro, não responder em 2s ou estiver em modo economia/VM, a camada de fundo exibe instantaneamente o wallpaper estático em cache.
   - Multi-monitor: cada saída recebe fundo próprio e o prompt de login aparece no monitor primário / sob o cursor.
   - Áudio **sempre mudo** no greeter por padrão (`--silent`), evitando som inesperado ao ligar o PC.
   - Teclado (`Caps Lock`, layout ativo), energia (`logind` via D-Bus) e troca de sessão (`/usr/share/wayland-sessions` + `/usr/share/xsessions`) nativos.
4. **Higiene e reversibilidade:** instalador opt-in (nunca substitui o `gdm.service` sem confirmação explícita) e comando simples para voltar ao GDM (`systemctl disable greetd && systemctl enable gdm`).

---

## 4. Pontos de Atenção Antes de Implementar

- **Tela de bloqueio da sessão (`Super+L`) vs. Login inicial (Boot/Logout):**
  - Substituir o GDM por `greetd` cobre **boot, troca de usuário e logout**.
  - O bloqueio de tela dentro do GNOME (`Super+L`) continua sob responsabilidade do `ScreenShield` do GNOME Shell — onde futuramente também podemos aplicar o visual **Zen Glass** via módulo opcional do `bocchi-box@is-suzart`!
- **Keyring / desbloqueio automático (PAM):** configurar `/etc/pam.d/greetd` com `pam_gnome_keyring.so` para que o login desbloqueie o chaveiro do GNOME automaticamente (sem pedir senha de novo ao abrir navegador/VS Code).
- **Permissões de leitura das cenas do Steam Workshop:** definir se o usuário `greeter` terá ACL somente leitura (`setfacl -R -m u:greeter:rX`) na pasta `workshop/content/431960` ou se espelhamos apenas a cena ativa selecionada para `/var/lib/bocchi-greeter/active-scene`.

---

## 5. Etapas Sugeridas (quando decidirmos construir)

1. **MVP `bocchi-greeter` (GTK 4 + `gtk4-layer-shell`):** layout **Zen Glass** (Curtain + Unlock), leitura de `palette.css` / `style.json`, IPC com `greetd`, sessão e energia via `logind`, testável em janela normal ou `cage` aninhado antes de mexer no sistema.
2. **Camada Wallpaper Engine + fallback estático:** supervisor leve que lança `linux-wallpaperengine --silent` com timeout/fallback automático para imagem estática.
3. **Sync no `Bocchi Tweaks`:** card opcional em `Carrossel` / `Tela de login` para escolher modo (GDM atual vs. Bocchi Greeter), layout padrão (`Zen Glass` / `Bento` / `Lateral`) e testar em preview local.
4. **Alinhamento do `ScreenShield` (`Super+L`):** opcionalmente levar a estética **Zen Glass** também para a tela de bloqueio dentro da sessão GNOME.
