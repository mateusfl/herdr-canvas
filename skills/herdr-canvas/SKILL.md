---
name: herdr-canvas
description: >-
  Create, connect, group (frames), loop (check gates), link to live agent
  terminals, update, arrange, and track task, feature, fix, check, and idea
  cards with directed dependencies on the user's Herdr Canvas panel for a space.
  Use when asked to put tasks, dependency graphs, validation loops, grouped
  phases, or plans on the Herdr canvas, track work visually in Herdr, update
  card status/checklists, or when a prompt includes a `[herdr-canvas-skill ...]`
  or `[card #C-XX ...]` reference.
---

# Herdr Canvas

Manage spatial cards, directed dependency arrows (`A → B`), cyclic validation
loops (`gate ↺ entry`), named frames (card groups), and live agent links on the
user's Herdr **Canvas** side panel. Changes written by the CLI reload live in
Herdr locally and sync to Markdown files under
`~/.config/herdr-app/data/canvas/cards/` (including `depends_on`, `blocks`,
`loops`, and `agent` frontmatter fields).

For a headless remote space, execute this CLI on the server where the agent is
running. The panel on the computer uses the existing hc connection to read and
write the same board; it refreshes periodically. Use the unqualified `sp...`
ID from the skill reference. Before the first board exists, space discovery
without a running Herdr App may not find it by name; pass the ID explicitly.
On conflict, reload the board before reapplying the edit. If the connection
drops during a save, check the server before retrying because the save may
already have committed. The panel limits uploads to 5 MiB per image, and a
full board read is subject to the 8 MiB hc output limit.
Use the CLI for remote card updates so the panel sees them. Direct changes to
remote Markdown files are outside the panel's file watch.

Boards for remote spaces created by older versions may still be stored locally.
When the remote board is missing, the panel reports the local copy and avoids
creating an empty remote board. Follow the
[migration procedure](#migrate-a-legacy-board-stored-locally).

## Installation and troubleshooting

- Keep the desktop and remote CLI on the same version. Rerun the installer to
  update them. With `hc` present, automatic mode selects headless if
  `herdr-app` is absent, or if the shell has neither a graphical session nor
  an app socket. Use `./install.sh --headless` for CLI, skill, and image
  support only, or `./install.sh --desktop` for the graphical integration.
- If the panel cannot find the CLI, confirm the installed path in
  `~/.config/herdr-canvas/installation.json`. The installer records that path
  even with custom skill or bin directories. `HERDR_CANVAS_CLI` can override
  discovery in the environment of the core that runs the CLI.
- Set `HERDR_APP_HOME` when the app or server uses a custom data directory.
  For an alternate mod name, run
  `./install.sh --desktop --mod-name herdr-canvas --no-layout`, then update the
  layout references. The standard uninstaller removes the default `canvas`
  mod and layout integration. For an alternate name, switch to a layout that
  does not use that mod before removing its integration.

## CLI

Run `herdr-canvas` (or `python3 ~/.agents/skills/herdr-canvas/scripts/canvas_cli.py`).

### Inspect spaces, cards, loops, and frames

```bash
herdr-canvas spaces
herdr-canvas list                                  # cards, deps, loops, frames, and linked agents
herdr-canvas list --space <space-id-or-name> --json
herdr-canvas show C-01 --space <space-id>          # metadata + full body/checklist + loops + frame + images
herdr-canvas show C-01 --space <space-id> --json
herdr-canvas frames --space <space-id>             # list named frames and their member cards
```

When `--space` is omitted, the CLI picks the space matching `$PWD` (excluding
`$HOME`), falling back to Herdr's currently active space. When the user drops a
`[herdr-canvas-skill · space: "<name>" (<space-id>) ...]` reference, pass
`--space <space-id>` explicitly so cards land on the exact board they see.

### Create cards (with dependencies and optional frame)

```bash
# Root prerequisite card (optionally placed straight into a named frame)
herdr-canvas add \
  --space <space-id> \
  --type feature \
  --status doing \
  --priority high \
  --frame "Phase 1: API" \
  --title "Define API contract" \
  --body "OpenAPI schema and base endpoints.\n- [x] Routes\n- [ ] Validation"

# Parallel dependent cards (automatically connects C-01 -> new card and places to the right)
herdr-canvas add --space <space-id> --type task --after C-01 --frame "Phase 1: API" \
  --title "Implement backend" \
  --body "Handlers and persistence."

herdr-canvas add --space <space-id> --type task --after C-01 --frame "Phase 1: API" \
  --title "Implement frontend" \
  --body "Screen and HTTP integration."

# Quality gate / validation card waiting on BOTH parallel branches
herdr-canvas add --space <space-id> --type check --after C-02 --after C-03 --frame "Phase 1: API" \
  --title "QA + E2E Gate" \
  --body "Validate full integrated flow.\n- [ ] Lint and typecheck\n- [ ] E2E tests"
```

Valid values:
- `--type`: `idea` | `feature` | `fix` | `task` | `check` (use `check` for quality gates, test suites, lint, or review checkpoints)
- `--status`: `todo` | `doing` | `done`
- `--priority`: `low` | `med` | `high`

### Connect, disconnect, and cyclic validation loops

Direction `FROM → TO` means **`FROM` must finish before `TO`** (`TO` depends on `FROM`).
For cyclic review/test/fix loops (`entry → ... → gate ↺ entry` until an objective condition passes):

```bash
herdr-canvas connect C-01 C-02 --space <space-id>
herdr-canvas disconnect C-01 C-02 --space <space-id>
herdr-canvas disconnect C-02 --all --space <space-id>

# Create/update a loop back-edge from gate -> entry (default max_iterations: 5)
herdr-canvas loop C-04 C-02 --until "E2E tests and lint pass" --max 5 --space <space-id>
# On failed check: increments iteration, appends log at bottom of .md, reopens cycle cards to todo
herdr-canvas loop-retry C-04 --reason "Contract test failed" --space <space-id>
# Selective reopen (keeps passing parallel branches done; gate is always reopened):
herdr-canvas loop-retry C-04 --reopen C-02 --reason "Targeted backend fix" --space <space-id>
herdr-canvas loop-retry C-04 --only-gate --reason "Re-run gate only" --space <space-id>
# On passed check: marks gate done and satisfies the loop
herdr-canvas loop-pass C-04 --space <space-id>
```

Loop metadata is synced into each cycle card's Markdown frontmatter under `loops:` (`role: entry | step | gate`, `nodes`, `until`, `iteration`, `max_iterations`, `on_fail`/`on_pass`), with retry history appended at the bottom under `<!-- canvas-loop-log -->`.

Visual semantics on the Canvas:
- Arrows turn **green** once the prerequisite card is marked `done` (unblocked).
- Dependent cards with unfinished prerequisites display a `← #C-XX` waiting badge.
- Loop back-edges render as a color-gradient top arc with iteration counter (`1/5`) and `until` badge.

### Group cards into named frames

Frames render a tinted auto-wrapping area behind their member cards with a
draggable title pill so the user can read phases/tracks at a glance and drag an
entire block together. A card belongs to at most one frame; frames left empty
are removed automatically.

```bash
# Group existing cards into a named frame (colors: accent, blue, green, purple, cyan, red)
herdr-canvas frame C-01 C-02 C-03 C-04 --title "Phase 1: API" --color blue --space <space-id>
# List frames in the space
herdr-canvas frames --space <space-id>
# Rename, recolor, add/remove cards, or replace members
herdr-canvas frame-update "Phase 1: API" --color green --add C-05 --space <space-id>
herdr-canvas frame-update "Phase 1: API" --remove C-05 --space <space-id>
# Ungroup a frame without deleting its cards
herdr-canvas unframe "Phase 1: API" --space <space-id>
```

You can also pass `--frame "<title>"` directly on `herdr-canvas add` to append
new cards to an existing frame (or create it automatically on the first card).

### Update progress, checklists, and images

```bash
herdr-canvas update C-01 --space <space-id> --status doing
herdr-canvas update C-01 --space <space-id> --check "Validation"
herdr-canvas update C-01 --space <space-id> --append "Done." --status done
herdr-canvas attach-image C-01 /path/to/shot1.png /path/to/shot2.png --mention --space <space-id>
```

### Migrate a legacy board stored locally

Run the command on the computer that has the old board. The default checks the
source and remote destination and prepares a bundle without copying board data;
`--apply` performs the copy through `hc exec`:

```bash
herdr-canvas migrate --space servidor-teste/sp123
herdr-canvas migrate --space servidor-teste/sp123 --apply
```

Manual edits in the local card Markdown are included. Images must be present
under the board's `refs/` folder and be at most 5 MiB each. The bundle is
limited to 32 MiB. The source stays in place as a backup. Migration refuses an
existing remote board or card directory. If the command reports an unknown
result after a timeout or lost reply, inspect the remote board before running
`--apply` again.

Cards may reference screenshots/images as `[imagem N]` in their Markdown body; the actual files live right alongside the cards under `~/.config/herdr-app/data/canvas/cards/<spaceSlug>/refs/` and their exact paths are listed under `<!-- canvas-images -->` at the bottom of the card's `.md` file.

### Link cards to agent terminals

A linked card shows a live pill on the Canvas (`working`, needs you, idle, or
closed); clicking it focuses that terminal. Dragging a card onto a terminal
links it automatically.

```bash
herdr-canvas assign C-01 "$HC_TERMINAL_ID" --space <space-id>   # the terminal you run in
herdr-canvas assign C-02 t7 --label "claude t7" --space <space-id>
herdr-canvas unassign C-01 --space <space-id>
```

Pass a terminal address (`t7`, or `machine/t7`), not its name. The link is
stored as `agent: <terminal>` in the card's frontmatter and as `agent` in
`list --json`.

### Move, arrange, archive, and delete

```bash
herdr-canvas move C-02 --space <space-id> --x 276 --y 16
herdr-canvas arrange --space <space-id> --group-by deps    # topological left->right layers
herdr-canvas arrange --space <space-id> --group-by frame   # one lane per named frame
herdr-canvas arrange --space <space-id> --group-by status
herdr-canvas arrange --space <space-id> --group-by type
herdr-canvas arrange --space <space-id>                    # auto: deps if edges exist, else grid
herdr-canvas archive C-01 C-02 --space <space-id>          # hide completed cards into Archived (Arquivados)
herdr-canvas unarchive C-01 --space <space-id>             # restore from Archived (Arquivados)
herdr-canvas list --space <space-id> --archived            # list archived cards
herdr-canvas delete C-03 --space <space-id>
```

## Modeling & Layout Guidelines (Best Practices)

Cards are `264px` wide and snap to an `8px` grid. Prefer rich, structured boards
over flat card dumps:

1. **Inspect before adding**: run `herdr-canvas list --space <id>` to see
   existing cards, dependencies, loops, and frames so you avoid duplicates and
   attach new work cleanly to the existing board.
2. **Model sequential vs. parallel work explicitly**:
   - **Sequential chain**: `C-01 → C-02 → C-03` via `--after` on each step.
   - **Parallel fan-out + join**: connect one root to multiple parallel cards (`--after C-01` on each), then join all parallel branches into a `--type check` validation card (`--after C-02 --after C-03`).
3. **Default to `check` gates + cyclic loops for verifiable work**:
   - Whenever a task, fix, or feature ends in tests, lint, build, QA, or visual review, add a `--type check` card at the end of the flow and close the cycle with `herdr-canvas loop <gate> <entry> --until "<objective exit condition>"`.
   - Common idiomatic patterns: `Task → Check (Loop)`, `Fix → Check (Loop)`, `Feature → 2-3 Parallel Tasks → Check (Loop)`.
   - Only omit a loop for purely exploratory/non-iterative work (e.g., `Idea → Feature → Task` discovery).
4. **Group multi-phase or multi-track boards with named frames**:
   - Whenever a board has 2+ distinct phases, epics, modules, or parallel workstreams (typically 4+ cards), group each cohesive cluster into a named frame (`--frame "<name>"` or `herdr-canvas frame ... --title "<name>" --color <color>`).
   - Use distinct colors across neighboring frames (`blue`, `green`, `purple`, `cyan`, `accent`, `red`) and frame cohesive connected sub-flows together so `arrange --group-by deps` keeps each frame compact and non-overlapping.
5. **Finish with `arrange`**:
   - Run `herdr-canvas arrange --space <id> --group-by deps` after building or editing multi-card graphs so flows align cleanly left-to-right with headroom for loop arcs and frame titles.
   - For standalone boards organized by topic without edges, use `--group-by frame` (if framed) or `--near <CODE> --side below|right`.
6. **Keep cards scannable**: concise title (<= 60 chars), brief body, and
   `- [ ]` checklists for multi-step cards so progress shows as `☑ done/total`.

## Mandatory Card Directives (Built-in Quality Gates)

Embed quality protocols directly into card bodies during planning so every
implementing or reviewing agent follows them automatically (not as an
afterthought):

1. **Cards with UI changes (`feature` / `task` / `fix`):** MUST include this
   blockquote in the card body:

   ```markdown
   > **Mandatory visual parity:** read and follow `~/.agents/skills/ui-visual-parity/SKILL.md` before implementing and during QA (state-by-state extraction, controls without default style bleed, sibling sweep, and the 5-dimension checklist).
   ```

2. **Cards with Backend / API / Test changes (`feature` / `task` / `fix`):**
   MUST include this blockquote in the card body:

   ```markdown
   > **Mandatory backend architecture and test discipline:** read and follow `~/.agents/skills/backend-architecture-discipline/SKILL.md` before implementing and during review (clean layers without monoliths/cycles, security/scope invariants, data/concurrency discipline, API hygiene, and `prune-tests` audit).
   ```

   *(Full-stack cards touching both UI and backend MUST include both
   blockquotes.)*

3. **`check` cards (validation gates with loops):** MUST list the applicable
   quality dimensions in their checklist and only run `herdr-canvas loop-pass`
   after genuinely validating them:
   - **UI gates:** real visual inspection against the prototype/screenshots in
     stable state across all 5 dimensions of `ui-visual-parity` (Geometry &
     Surfaces, Controls & Brand Color, Popovers/Menus & Icons, Cross-Region
     State, Animations & Console).
   - **Backend / API / Test gates:** real audit of cohesion & layering (no
     monoliths, orphan files, or circular dependencies), security & scope
     invariants (sanitization, tenant/relationship isolation, canonical
     creation), data & API hygiene (zero N+1, DB-side filtering, stateless
     handlers, lean payloads), and `prune-tests` audit (observable behavior
     only, domain-named test files < 600 lines, centralized fixtures).
   - If any dimension fails, run `herdr-canvas loop-retry <GATE> --reason "<failed dimension>"`
     (with `--reopen` on parallel fan-ins) instead of passing the gate.

## Tracking Workflow for Agents

1. **Plan & frame**: build the dependency graph with `--status todo` (and
   `--status doing` for active work), include the mandatory quality directives
   above in every UI and/or backend card body, add `--type check` + `loop` on
   verifiable deliverables, and group phases/tracks into named frames.
2. **Claim active work**: when you (or a helper agent) pick up a card, mark it
   `--status doing` and run `herdr-canvas assign <CODE> "$HC_TERMINAL_ID"` (or
   the helper's terminal address) so its live status pill appears on the Canvas.
3. **Track milestones live**: tick checklist items with `--check "<substring>"`
   and mark finished cards `--status done` so outgoing arrows turn green and
   unblock downstream cards visually.
4. **Use loop commands at gates (never just flip status manually)**:
   - If validation fails, run `herdr-canvas loop-retry <GATE> --reason "<what failed>"` — in parallel fan-ins, pass `--reopen <ONLY_FAILING_CARDS>` so already-passing sibling tasks stay `done`, or `--only-gate` to re-run just the check.
   - Only run `herdr-canvas loop-pass <GATE>` once the `--until` condition and all applicable quality gate dimensions (UI 5-dimension parity and/or backend architecture + `prune-tests` audit) have actually been verified.
5. **Keep boards fresh**: when past deliveries are completely finished and no
   longer needed on the active canvas, offer or use `herdr-canvas archive` to
   move them into Archived (`Arquivados`).
