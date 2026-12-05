# FutPlacar

**Overlay profissional para OBS Studio e painel de controle em tempo real para transmissões de futebol**, construído em **Rust + Tauri v2 + Axum**, 100% offline e com acesso via rede local (`http://futplacar.local`).

---

## Principais Recursos

### Placar & Cronômetro (OBS Browser Source)
- **Canal Alpha real (transparência perfeita em 1080p/4K)** — sem Chroma Key.
- **Presets de modalidade:** Futebol de Campo (`2x45'`), Society/Fut7 (`2x25'`), Futsal (`2x20'` regressivo com contador de faltas) e Customizado.
- **Cronômetro baseado em timestamp:** imune a *drift* e a quedas/reloads do OBS ou navegador.
- **4 Temas integrados:** *Broadcast Clássico de TV*, *Estilo Champions*, *Minimalista / Clean* e *Várzea*, além de posição, escala, margem de segurança e CSS customizado.
- **Tipografia de TV embarcada offline:** *Barlow Condensed* + *Inter* servidas localmente.
- **URLs separadas por camada no OBS:** `/overlay` (tudo), `/overlay/scorebug`, `/overlay/lower-third`, `/overlay/stats` e `/overlay/sponsors`.

### Eventos & Gráficos de Transmissão
- **Animações ao vivo:** Banner de **GOOOL!** com autor, número, assistência, tipo (*Normal*, *Pênalti*, *Gol Contra*), Cartões (amarelo, 2º amarelo, vermelho), Substituições e Acréscimos.
- **Disputa de Pênaltis** (com expansão automática para morte súbita) e **Banner de VAR** (*Checando / Confirmado / Anulado*).
- **Cards de Broadcast:** Pré-jogo (*Matchup*), Escalações com **Campinho Tático em SVG** automático pela formação (`4-3-3`, `4-4-2`, `3-5-2`...), Estatísticas da Partida, Intervalo / Fim de Jogo, Lower Thirds (*Preview → No Ar*) e Ticker rolante.
- **Gestão de Patrocinadores:** upload local de logos, carrossel acoplado ao placar, bloco de canto, banner com **QR Code automático**, patrocínio de eventos (*"Gol oferecido por..."*), grade no intervalo e relatório de exibições/tempo em tela.

### Operação, Rede Local & Automação
- **App Desktop (Tauri v2)** com **Monitor PGM ao vivo**, pílulas clicáveis *"NO AR"*, chips de jogadores em 1 clique, dock fixo no rodapé e **Undo/Redo** (até 50 ações).
- **DNS Local (mDNS):** acesso automático em `http://futplacar.local/overlay` e `http://futplacar.local/control` (tenta porta `80` com fallback para `8080+`, além de IP local + QR Code para operar pelo celular/tablet na beira do campo).
- **Persistência SQLite:** recuperação automática após queda (*crash recovery*) e biblioteca reutilizável de times/elencos.
- **Integração OBS WebSocket v5:** teste de conexão, troca automática de cenas por período e botão de salvar *Replay Buffer*.
- **API REST para Stream Deck / Bitfocus Companion** + proteção opcional por PIN.
- **Exportação:** Súmula da partida em Markdown (`/api/export/summary`) e **capítulos prontos para YouTube** (`/api/export/youtube`).

---

## Como Usar (Windows)

### Opção 1 — Baixar o Executável (Recomendado)
1. Baixe `futplacar.exe` na página de [Releases](../../releases).
2. Execute `futplacar.exe` (os dados e uploads serão salvos automaticamente na pasta `data/` ao lado do executável).
3. No **OBS Studio**, adicione uma fonte **Navegador (Browser Source)** em `1920x1080` com a URL:
   ```text
   http://futplacar.local/overlay
   ```
   *(ou o endereço IP exibido na aba **Tema, OBS & Rede**).*

### Modo Ultraleve (`--headless`)
Para consumo mínimo de RAM (~15 MB no PC da transmissão) operando pelo navegador ou celular:
```powershell
.\futplacar.exe --headless
```

---

## Atalhos de Teclado (Painel)
| Tecla | Ação |
| :--- | :--- |
| `Espaço` | Iniciar / Pausar cronômetro |
| `Q` / `A` | `+1` / `-1` Gol Casa |
| `W` / `S` | `+1` / `-1` Gol Visitante |
| `Ctrl+Z` / `Ctrl+Y` | Desfazer / Refazer |

## Endpoints Stream Deck / Bitfocus Companion (`POST`)
- `/api/goal/home` • `/api/goal/away`
- `/api/clock/toggle` • `/api/clock/reset`
- `/api/undo` • `/api/redo`
- `/api/obs/replay`

---

## Compilando do Código-Fonte

Requisitos: **Rust** (toolchain MSVC no Windows) e **WebView2** (nativo no Windows 10/11). Não requer Node.js.

```powershell
# Rodar em desenvolvimento
cargo +stable-x86_64-pc-windows-msvc run --bin futplacar

# Compilar executável otimizado (release)
cargo +stable-x86_64-pc-windows-msvc build --release --bin futplacar

# Executar testes unitários
cargo +stable-x86_64-pc-windows-msvc test --workspace
```

O executável final será gerado em `target/release/futplacar.exe`.
