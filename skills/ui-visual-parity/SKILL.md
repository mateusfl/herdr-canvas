---
name: ui-visual-parity
description: >-
  Visual parity and UI validation protocol against prototypes (Vercel, Figma,
  reference screenshots) and design systems. Use before planning,
  implementing, or validating any screen, component, or visual tweak to avoid
  ad-hoc fix rounds.
---

# UI Visual Parity — Execution and Validation Protocol

Companion skill for Herdr Canvas to eliminate visual rework on interface tasks.
Apply to **every card or feature that modifies UI** — from planning
(coordinator) to implementation (codex/agent) and browser QA.

---

## 1. Phase 0 — State-Based Visual Contract (before writing code)

Never infer styles solely from static screenshots or text descriptions when a
live prototype exists (Vercel, Storybook, Figma). Before delegating or coding:

1. **Inspect the live prototype** (e.g., via `agent-browser` at `1440×900`),
   extracting real `outerHTML`, classes, tokens, SVGs, and `getComputedStyle`.
2. **Map the State Matrix** (not just the idle screen):
   - `default`, `hover`, `focus`, `active`
   - `checked` / `selected` (1 item, multiple items, all)
   - `open` on **all** popovers, dropdowns, submenus, modals, and drawers
   - `compact` / collapsed (sidebar, accordions, collapsible lists)
   - `empty`, `loading`, `error`, `disabled`, and intermediate viewport (`1333×1080`)
3. **Map Cross-Region Side Effects:** list everything that changes in another
   area of the screen when the user interacts with a control (e.g., selecting
   items in Triage updates the counter/progress bar in the Sidebar **and** opens
   the Dock).
4. **Separate visual design from domain logic:**
   - **Prototype is the source of truth** for geometry, colors, spacing,
     icons, micro-interactions, and animations.
   - **Live system is the source of truth** for data, official statuses,
     business rules, and role-based permissions.
5. **Consolidate the contract** into a short reference file (e.g.,
   `references/ui-contract.md` or round guide) before dispatching implementers.

---

## 2. Form Primitives & Legacy Stack Conflicts

Before building any component or form:

1. **Audit global CSS resets and plugins** (e.g., `@tailwindcss/forms`,
   legacy Bootstrap):
   - Explicitly verify the actual appearance of `<input type="checkbox">`,
     `<input type="radio">`, `<input>`, `<textarea>`, and `<select>` in
     `:checked`, `:focus`, and `:focus-visible` states.
   - **Zero blue bleed rule:** never let default browser styles or
     `@tailwindcss/forms` (`#2563eb`) bleed through on screens using a
     different primary color.
   - For inputs/textareas inside composite wrappers (e.g., a prompt box with
     side buttons or a search field with an icon), zero out `border`,
     `outline`, and `box-shadow` on internal `:focus` and concentrate visual
     focus on the wrapper via `:focus-within`.
2. **Validate the visual generation of catalog components (`components/`):**
   - Reuse existing components **only** when their visual structure belongs to
     the same generation as the target design.
   - If a shared component brings borders, backgrounds, or layouts from an
     earlier generation (e.g., double-bordered card + gray rail when the design
     is a clean list with dividers), **do not** force the legacy component or
     alter the shared component in ways that break other screens — create a
     variant or a new component.
3. **Establish the primitives layer in the foundation (R0):** checkbox, radio,
   input/textarea/select focus, and surface tokens must be built right from
   the start of the screen, never patched field-by-field at the end.

---

## 3. Sibling Sweep Rule (Mandatory)

Whenever you create or fix a visual pattern in one component, **immediately
sweep all functional siblings** on the same surface/feature and apply the same
pattern in the same pass:

- Main list ↔ Triage / secondary lists (cards/items)
- Bulk-action bar/Dock ↔ other docks on the same screen
- Adjusted popover/menu ↔ **all** other popovers and menus on the screen
  (icons, semantic icon colors, subtitles/hints, widths, and dividers)
- Fixed input/checkbox ↔ **all** inputs/checkboxes/textareas/selects in the
  same feature

---

## 4. Micro-Interactions, Animations, and Responsiveness

1. **Transitions aligned with the real layout:**
   - Popovers/menus: smooth enter/exit (`fade + scale + directional slide`).
   - Flexible sidebars: transition `width` **and** `flex-basis` together
     (never `width` alone if flex uses `flex-basis`, otherwise there is an
     abrupt jump).
   - Fixed docks: sync `left` with the sidebar transition + vertical slide on
     enter/exit.
   - Action/rail buttons: tactile feedback (`active:scale(0.97)` when not
     disabled) and smooth color/border transitions.
2. **Mandatory CSS rules:**
   - Hovers always inside `@media (hover: hover) and (pointer: fine)`.
   - Animations always respecting `@media (prefers-reduced-motion: reduce)`.
   - Variable strings (names, titles, tags) always with `truncate` + `title`.
3. **Verified compilation:** after changing Tailwind classes, recompile the
   final CSS (e.g., `tw.css`) and confirm via `rg` that the new classes exist
   in the compiled output.

---

## 5. Differential Visual QA Gate (5 Dimensions)

Browser QA must not only verify "it works" — it must capture screenshots in a
**stable state** (after animations settle, e.g., `wait 300-500ms`) across the
same interactive states as the prototype and explicitly audit all 5 dimensions:

| # | Dimension | What to prove |
|---|---|---|
| 1 | **Geometry & Surfaces** | Max widths, borders (absence of extra cards/borders), dividers, tab/header alignment, and `scrollWidth <= innerWidth` at `1440×900` and `1333×1080`. |
| 2 | **Controls & Brand Color** | Checkboxes, radios, selects, inputs, and textareas in `:checked` and `:focus` without default browser or `@tailwindcss/forms` blue bleed. |
| 3 | **Popovers, Menus & Icons** | All menus open: presence of icons, semantic colors, subtitles/hints, headers, and item order matching the design. |
| 4 | **Cross-Region State** | Interactions that propagate to other regions (e.g., selection → preview in sidebar + dock; edit → return without locking collapse/filters). |
| 5 | **Animations & Console** | `getComputedStyle` of key transitions, zero console errors (empty `agent-browser errors`), and real visual inspection of screenshots. |

---

## 6. Standard for Herdr Canvas Cards

When creating any task/fix/feature card involving visual changes, include this
explicit directive in the card body:

```markdown
> **Mandatory visual parity:** read and follow `~/.agents/skills/ui-visual-parity/SKILL.md` before implementing and during QA (state-by-state extraction, controls without default style bleed, sibling sweep, and the 5-dimension checklist).
```
