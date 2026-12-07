# Herdr Canvas

Painel espacial 2D de tarefas, fluxos de dependência e loops cíclicos para o **Herdr**, integrado com CLI (`herdr-canvas`) e pacote de skills prontas para agentes de IA (Claude Code, Codex, Antigravity/Gemini).

## Recursos

- **Cards espaciais por Space**: tipos `Idea`, `Feature`, `Fix`, `Task` e `Check` (gate de qualidade), status (`Todo` / `Doing` / `Done`), prioridade e checklists (`- [ ]`).
- **Auto-Flow direcional**: organiza grafos de dependência da esquerda para a direita com minimização de cruzamentos e reserva automática de corredores para setas longas.
- **Loops cíclicos (`gate ↺ entry`)**: feche um ciclo arrastando `○→` de um card posterior para um anterior — arco superior com gradiente de cor, condição de saída (`until`), limite de iterações (`max_iterations`, padrão `5`), histórico de rodadas no `.md` e comandos `loop` / `loop-retry` / `loop-pass`.
- **Templates de mini-fluxo**: o botão **`Fluxo ▾`** cria, em um clique, cards já conectados (`Task → Check`, `Fix → Check`, `Feature → 2 Tasks → Check`, os três com loop, e `Idea → Feature → Task`) em uma área livre do board; um único `Ctrl+Z` desfaz o bloco inteiro.
- **Frames (grupos nomeados)**: selecione cards e clique em **`Agrupar`** para criar uma área colorida ao fundo que acompanha os cards. Arraste o título para mover o bloco inteiro; duplo clique (ou `✎`) renomeia, troca a cor ou desagrupa sem apagar nada.
- **Zoom & Fit-to-View**: `Ctrl+Scroll`, pinça, controles flutuantes (`−`, `100%`, `+`, `Fit`) e atalhos `+`, `-`, `0`, `F`.
- **Multi-seleção & Arquivamento**: `Shift+clique` para selecionar vários cards, mover em grupo, arquivar/restaurar ou remover; filtro dedicado **`Arquivados`**.
- **Imagens com `Ctrl+V`**: cole screenshots direto na descrição para inserir `[imagem N]` com preview abaixo, salvando tudo localmente em `~/.config/herdr-app/data/canvas/cards/<space>/refs/` (sem sujar o repositório do projeto).
- **Bridge direta para terminais/agentes & dropdown de Skills**: arraste um card (botão direito) ou o botão **`Skill`** para qualquer terminal do Herdr para colar a referência automaticamente; clicar em **`Skill`** abre o menu com a skill geral (`herdr-canvas`) e as skills complementares de frontend (`ui-visual-parity`) e backend (`backend-architecture-discipline`) — clique para copiar, `Shift+clique` para colar no terminal ou use o ícone de pasta para abrir no gerenciador de arquivos.
- **Vínculo ao vivo card ↔ agente**: ao receber um card (por arraste ou `herdr-canvas assign`), o terminal fica vinculado a ele. Um pill mostra o estado ao vivo (`working`, precisando de você em vermelho pulsante, conectado ou encerrado); o clique foca o terminal, ou desvincula se ele já encerrou.

## Instalação (1 comando)

```bash
curl -fsSL https://raw.githubusercontent.com/mateusfl/herdr-canvas/main/install.sh | bash
```

Ou clonando localmente:

```bash
git clone https://github.com/mateusfl/herdr-canvas.git
cd herdr-canvas
./install.sh
```

### Servidor sem interface gráfica

Instale a mesma versão no computador com Herdr App e no servidor. O instalador
detecta o modo headless em um servidor sem interface gráfica com `hc`. Use
`./install.sh --headless` para selecionar esse modo explicitamente.

O board fica no servidor e aparece no painel do computador pela conexão
`hc`. Para opções de instalação e migração de boards antigos, consulte a
[skill do Herdr Canvas](skills/herdr-canvas/SKILL.md#installation-and-troubleshooting).

> **Modo desenvolvimento (`--link`)**: usa symlinks direto para o checkout do repositório, mantendo edições sempre rastreadas no git:
> ```bash
> ./install.sh --link
> ```

### O que o instalador faz

1. Instala o mod em `~/.config/herdr-app/mods/canvas/`.
2. Instala a CLI (`herdr-canvas`) e todas as skills do pacote (`herdr-canvas`, `ui-visual-parity` e `backend-architecture-discipline`) em `~/.agents/skills/` e cria o comando `~/.local/bin/herdr-canvas`.
3. Registra os symlinks de todas as skills em `~/.claude/skills/`, `~/.codex/skills/` e `~/.gemini/skills/` (para os agentes que você tiver instalados).
4. Cria um layout clonado não-destrutivo (`main-canvas`) com o botão **Canvas** na barra superior e destaque de drop nos cabeçalhos dos painéis — sem alterar arquivos shipados do Herdr.
5. Executa `herdr-app check` para validar o carregamento.

### Skills incluídas no pacote (`skills/`)

- **`herdr-canvas`** (`skills/herdr-canvas/SKILL.md`): skill geral do Canvas — CLI, modelagem de grafos, loops de validação, frames, vínculo com terminais e diretivas obrigatórias de qualidade nos cards.
- **`ui-visual-parity`** (`skills/ui-visual-parity/SKILL.md`): protocolo de paridade visual e QA diferencial de UI (contrato visual por estados, primitivos de formulário, varredura de irmãos e checklist em 5 dimensões).
- **`backend-architecture-discipline`** (`skills/backend-architecture-discipline/SKILL.md`): protocolo de arquitetura limpa de backend, isolamento de escopo/segurança, disciplina de dados/concorrência, higiene de API e auditoria `prune-tests`.

### Requisitos

- **Herdr App** para a interface gráfica; no servidor remoto basta `hc` e a CLI/skills instaladas em modo headless.
- **Python 3.10+**
- Opcional (para `Ctrl+V` de imagens): `wl-paste` (Wayland), `xclip` (X11) ou macOS nativo (`osascript` / `pngpaste`).

## Atalhos no Canvas

| Ação | Atalho |
|---|---|
| Criar card | Duplo clique no fundo ou `+ Card` |
| Criar mini-fluxo | Botão `Fluxo ▾` (`↑`/`↓` escolhem, `Enter` cria, `Esc` fecha) |
| Editar card | Duplo clique no card |
| Menu de contexto | Clique rápido com botão direito no card |
| Enviar referência p/ terminal (e vincular) | Arrastar card com botão direito até o terminal |
| Focar ou desvincular o agente | Clique no pill do card, ou menu de contexto |
| Multi-seleção | `Shift + clique` (`Ctrl+A` seleciona todos, `Esc` limpa) |
| Agrupar em um Frame | Selecionar cards e clicar em `Agrupar` |
| Mover / editar um Frame | Arrastar o título · duplo clique no título ou `✎` |
| Conectar dependência / loop | Arrastar `○→` até outro card |
| Zoom | `Ctrl + Scroll`, pinça, `+`, `-`, `0` (100%) e `F` (Fit) |
| Buscar card | `/` ou `Ctrl + F` (`↑`/`↓` navegam, `Enter` foca em 100%, `Esc` fecha) |
| Cadeia de impacto | `I` com card selecionado, ou botão `Cadeia` (upstream, downstream e loops; `Esc` desliga) |
| Colar imagem na descrição | `Ctrl + V` (ou `Ctrl + Shift + V`) dentro do editor |

## CLI (`herdr-canvas`)

```bash
herdr-canvas spaces
herdr-canvas list
herdr-canvas show C-01                         # metadados, loops, frame, imagens e corpo/checklist completos
herdr-canvas add --type feature --frame "Fase 1: API" --title "Implementar endpoint" --body "- [ ] Rota\n- [ ] Testes"
herdr-canvas add --type check --after C-01 --frame "Fase 1: API" --title "Validar E2E"
herdr-canvas loop C-02 C-01 --until "Testes E2E e lint verdes" --max 5
herdr-canvas loop-retry C-02 --reason "Falhou teste de contrato"
herdr-canvas loop-retry C-02 --reopen C-01 --reason "Ajuste pontual"   # ou --only-gate
herdr-canvas loop-pass C-02
herdr-canvas frame C-01 C-02 --title "Fase 1: API" --color blue        # criar grupo nomeado
herdr-canvas frame-update "Fase 1: API" --color green --add C-03       # renomear, recolorir ou editar membros
herdr-canvas frames                                                    # listar frames do space
herdr-canvas unframe "Fase 1: API"                                     # desagrupar sem apagar cards
herdr-canvas attach-image C-02 shot1.png shot2.png --mention           # múltiplas imagens em 1 chamada
herdr-canvas assign C-01 "$HC_TERMINAL_ID"    # vincula o terminal atual (ou t7, machine/t7)
herdr-canvas unassign C-01
herdr-canvas arrange                          # --group-by deps | frame | status | type
herdr-canvas archive C-01 C-02
```

## Desinstalar

```bash
./uninstall.sh
```

O comando remove a instalação padrão e preserva os dados em
`~/.config/herdr-app/data/canvas/`.
