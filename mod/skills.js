// Skills dropdown popup: lists the primary herdr-canvas skill at the top followed
// by each companion skill referenced in herdr-canvas/SKILL.md, with quick copy,
// Shift+click paste-to-terminal, and reveal-in-file-manager button per skill.
import * as fs from "fs/promises";
import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import {
  appHome,
  home,
  spaces,
  panes,
  focused,
  closeOverlay,
  theme,
  notify,
  readTextFile,
  exec,
  checking,
  window as herdrWindow,
} from "herdr";
import {
  formatSkillReference,
  enqueuePanelAction,
  isDetachedWindow,
  withAlpha,
} from "./store.js";

const PRIMARY_SKILL_ID = "herdr-canvas";
const FALLBACK_COMPANION_IDS = [
  "ui-visual-parity",
  "backend-architecture-discipline",
];

const FALLBACK_DESCRIPTIONS = {
  "herdr-canvas": "Skill geral do Canvas (cards, dependências, loops, frames e diretivas)",
  "ui-visual-parity": "Paridade visual e validação de UI contra protótipos",
  "backend-architecture-discipline": "Arquitetura limpa de backend, dados, APIs e testes",
};

const SKILL_PATH_RE = /~\/\.agents\/skills\/([a-zA-Z0-9._-]+)\/SKILL\.md/g;

let cachedSkills = null;

function buildSkillEntry(slug, primary, description = null, exists = true) {
  const userHome = home().replace(/\/+$/, "");
  const displayDir = `~/.agents/skills/${slug}`;
  const displayFile = `${displayDir}/SKILL.md`;
  const absDir = `${userHome}/.agents/skills/${slug}`;
  const absFile = `${absDir}/SKILL.md`;
  return {
    id: slug,
    primary: Boolean(primary),
    displayDir,
    displayFile,
    absDir,
    absFile,
    description: description || FALLBACK_DESCRIPTIONS[slug] || displayFile,
    exists: Boolean(exists),
  };
}

function defaultSkillList() {
  return [
    buildSkillEntry(PRIMARY_SKILL_ID, true),
    ...FALLBACK_COMPANION_IDS.map((id) => buildSkillEntry(id, false)),
  ];
}

function extractSkillDescription(markdown) {
  if (!markdown) return null;
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(markdown);
  if (fm) {
    const lines = fm[1].split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const m = /^description:\s*(.*)$/.exec(lines[i]);
      if (!m) continue;
      const raw = m[1].trim();
      if (/^[>|][+-]?$/.test(raw)) {
        const parts = [];
        for (let j = i + 1; j < lines.length; j++) {
          if (/^[ \t]+/.test(lines[j])) {
            parts.push(lines[j].trim());
          } else if (lines[j].trim() === "") {
            continue;
          } else {
            break;
          }
        }
        const joined = parts.join(" ").replace(/\s+/g, " ").trim();
        if (joined) return joined;
      } else if (raw) {
        const cleaned = raw.replace(/^["']|["']$/g, "").replace(/\s+/g, " ").trim();
        if (cleaned) return cleaned;
      }
    }
  }
  const heading = /^#\s+([^\r\n]+)/m.exec(markdown);
  return heading ? heading[1].trim() : null;
}

function extractCompanionIds(canvasSkillMarkdown) {
  if (!canvasSkillMarkdown) return [...FALLBACK_COMPANION_IDS];
  const seen = new Set([PRIMARY_SKILL_ID]);
  const ids = [];
  SKILL_PATH_RE.lastIndex = 0;
  let match;
  while ((match = SKILL_PATH_RE.exec(canvasSkillMarkdown)) !== null) {
    const slug = match[1];
    if (!seen.has(slug)) {
      seen.add(slug);
      ids.push(slug);
    }
  }
  return ids;
}

export function getCachedCanvasSkills() {
  if (!cachedSkills) {
    cachedSkills = defaultSkillList();
  }
  return cachedSkills;
}

export async function loadCanvasSkills() {
  const primaryBase = buildSkillEntry(PRIMARY_SKILL_ID, true);
  const primaryText = await readTextFile(primaryBase.absFile).catch(() => null);
  const companionIds = extractCompanionIds(primaryText);
  const allIds = [PRIMARY_SKILL_ID, ...companionIds];

  const entries = await Promise.all(
    allIds.map(async (slug, idx) => {
      const isPrimary = idx === 0;
      const base = buildSkillEntry(slug, isPrimary);
      const text = isPrimary
        ? primaryText
        : await readTextFile(base.absFile).catch(() => null);
      const exists = text !== null ? true : await fs.exists(base.absDir).catch(() => false);
      const desc = extractSkillDescription(text);
      return buildSkillEntry(slug, isPrimary, desc, exists);
    }),
  );

  cachedSkills = entries;
  return entries;
}

function toFileUri(absPath) {
  return (
    "file://" +
    String(absPath)
      .split("/")
      .map((seg) => encodeURIComponent(seg).replace(/'/g, "%27"))
      .join("/")
  );
}

async function callLinuxFileManager1(method, absPath) {
  if (!absPath) return false;
  const uri = toFileUri(absPath);
  const res = await exec("gdbus", [
    "call",
    "--session",
    "--dest",
    "org.freedesktop.FileManager1",
    "--object-path",
    "/org/freedesktop/FileManager1",
    "--method",
    `org.freedesktop.FileManager1.${method}`,
    `['${uri}']`,
    "",
  ]).catch(() => null);
  return Boolean(res && res.code === 0);
}

export async function revealSkillInFileManager(skill) {
  const absDir = skill?.absDir;
  const absFile = skill?.absFile;
  if (!absDir) return;
  const platform = herdrWindow?.()?.platform;
  try {
    if (platform === "macos") {
      const r1 = absFile ? await exec("open", ["-R", absFile]).catch(() => null) : null;
      if (r1 && r1.code === 0) return;
      const r2 = await exec("open", [absDir]);
      if (r2.code === 0) return;
    } else if (platform === "windows") {
      const r1 = absFile ? await exec("explorer", [`/select,${absFile}`]).catch(() => null) : null;
      if (r1 && r1.code === 0) return;
      const r2 = await exec("explorer", [absDir]);
      if (r2.code === 0) return;
    } else {
      // Prefer freedesktop FileManager1 (activates Flea/Nautilus/Dolphin detached and selects SKILL.md).
      if (await callLinuxFileManager1("ShowItems", absFile)) return;
      if (await callLinuxFileManager1("ShowFolders", absDir)) return;
      // Fallback: launch xdg-open detached so Herdr's exec pipe/timeout never blocks or kills it.
      const r = await exec("sh", [`${appHome()}/mods/canvas/canvas_desktop.sh`, "open-directory", absDir]);
      if (r.code === 0) return;
      if (r.code === 2) {
        notify({
          title: "Pasta da skill não encontrada",
          body: skill.displayDir || absDir,
          level: "warning",
          timeout: 2400,
        });
        return;
      }
    }
  } catch {
    // Fall through to warning toast below.
  }
  notify({
    title: "Não foi possível abrir o gerenciador",
    body: skill.displayDir || absDir,
    level: "warning",
    timeout: 2400,
  });
}

function resolveFocusedTerminalTarget(space) {
  if (!space) return null;
  const f = focused();
  const activeTab = space.tabs?.find((tb) => tb.active);
  const tabPanes = panes().filter((pn) => pn.tab === activeTab?.id && pn.terminal);
  const target = tabPanes.find((pn) => pn.pane === f?.pane) ?? tabPanes[0];
  if (!target) return null;
  return {
    pane: target.pane,
    terminal: target.terminal,
    label: target.name || target.program?.name || target.title || target.terminal,
  };
}

export function initSkills(view, _p, cx) {
  view.skillAt = 0;
  view.opening = false;
  view.skills = getCachedCanvasSkills();
  view.handle = cx.focus_handle();
  view.handle.focus();
  if (checking()) return;
  cx.spawn(async (cx) => {
    const loaded = await loadCanvasSkills();
    view.skills = loaded;
    if (view.skillAt >= loaded.length) view.skillAt = 0;
    cx.notify();
  });
}

function runSkillChoice(p, skill, pasteToTerminal, cx) {
  if (!skill) return;
  const space = spaces().find((s) => s.id === p.spaceId) ?? spaces().find((s) => s.active);
  if (pasteToTerminal) {
    if (isDetachedWindow()) {
      enqueuePanelAction({
        kind: "pasteSkill",
        space,
        target: { pane: null, terminal: null, label: "janela principal" },
        skill,
      });
      closeOverlay(p.overlay);
      return;
    }
    const target = resolveFocusedTerminalTarget(space);
    if (target) {
      enqueuePanelAction({ kind: "pasteSkill", space, target, skill });
      closeOverlay(p.overlay);
      return;
    }
  }
  const ref = formatSkillReference(space, skill);
  cx.write_to_clipboard(ref);
  closeOverlay(p.overlay);
  notify({
    title: `Skill ${skill.id} copiada`,
    body: skill.displayFile,
    level: "info",
    timeout: 2200,
  });
}

function runOpenSkillFolder(view, p, skill, cx) {
  if (!skill || view.opening) return;
  view.opening = true;
  // Close only after the fast D-Bus/detached launch finishes so the task is never torn down early.
  cx.spawn(async () => {
    try {
      await revealSkillInFileManager(skill);
    } finally {
      closeOverlay(p.overlay);
    }
  });
}

export function renderSkills(view, p) {
  const t = theme();
  const skills = Array.isArray(view.skills) && view.skills.length > 0
    ? view.skills
    : getCachedCanvasSkills();
  const count = skills.length;

  return v_flex()
    .id("canvas-skills")
    .track_focus(view.handle)
    .w_full()
    .min_h(0)
    .p(5)
    .bg(t.popover)
    .text_size(12.5)
    .on_key_down((e, cx) => {
      if (e.key === "down") view.skillAt = (view.skillAt + 1) % count;
      else if (e.key === "up") view.skillAt = (view.skillAt + count - 1) % count;
      else if (e.key === "enter") {
        runSkillChoice(p, skills[view.skillAt], Boolean(e.modifiers?.shift), cx);
        return;
      } else if (e.key === "escape") {
        closeOverlay(p.overlay);
        return;
      } else return;
      cx.notify();
    })
    .child(
      h_flex()
        .px(8)
        .py(5)
        .mb(4)
        .gap(6)
        .items_center()
        .border_b(1)
        .border_color(t.border)
        .child(
          div()
            .flex_1()
            .text_size(11)
            .font_semibold()
            .text_color(t.muted)
            .child("Skills do Canvas"),
        )
        .child(
          div()
            .text_size(10)
            .text_color(t.dim)
            .child("clique: copiar"),
        ),
    )
    .children(
      skills.map((skill, i) => {
        const showSep = i === 1;
        return v_flex()
          .when(showSep, (el) => el.child(div().mx(7).my(4).h(1).bg(t.border)))
          .child(
            h_flex()
              .id(`skill-row-${skill.id}`)
              .px(8)
              .py(6)
              .gap(8)
              .rounded(7)
              .items_center()
              .when(i === view.skillAt, (el) => el.bg(t.selected))
              .hover((s) => s.bg(t.hover))
              .child(
                v_flex()
                  .id(`skill-pick-${skill.id}`)
                  .flex_1()
                  .min_w(0)
                  .gap(2)
                  .cursor_pointer()
                  .tooltip(`${skill.displayFile} · Clique p/ copiar · Shift+clique p/ colar no terminal`)
                  .on_click((e, cx) => {
                    runSkillChoice(p, skill, Boolean(e.modifiers?.shift), cx);
                  })
                  .child(
                    h_flex()
                      .gap(5)
                      .items_center()
                      .min_w(0)
                      .when(skill.primary, (el) =>
                        el.child(
                          svg("mods/canvas/sparkle.svg")
                            .size(12)
                            .flex_none()
                            .text_color(t.ansi2),
                        ),
                      )
                      .child(
                        div()
                          .truncate()
                          .text_size(12)
                          .font_medium()
                          .text_color(skill.exists ? t.foreground : t.muted)
                          .child(skill.id),
                      )
                      .when(skill.primary, (el) =>
                        el.child(
                          div()
                            .flex_none()
                            .px(4)
                            .py(1)
                            .rounded(4)
                            .bg(withAlpha(t.ansi2, "22"))
                            .text_size(9.5)
                            .font_semibold()
                            .text_color(t.ansi2)
                            .child("geral"),
                        ),
                      )
                      .when(!skill.exists, (el) =>
                        el.child(
                          div()
                            .flex_none()
                            .px(4)
                            .py(1)
                            .rounded(4)
                            .bg(withAlpha(t.ansi3, "22"))
                            .text_size(9.5)
                            .text_color(t.ansi3)
                            .child("ausente"),
                        ),
                      ),
                  )
                  .child(
                    div()
                      .truncate()
                      .text_size(10.5)
                      .text_color(t.muted)
                      .child(skill.description),
                  ),
              )
              .child(
                h_flex()
                  .id(`skill-open-${skill.id}`)
                  .w(24)
                  .h(24)
                  .flex_none()
                  .rounded(5)
                  .items_center()
                  .justify_center()
                  .cursor_pointer()
                  .border_1()
                  .border_color(withAlpha(t.border, "00"))
                  .hover((s) => s.bg(withAlpha(t.foreground, "14")).border_color(t.border))
                  .tooltip(`Abrir no gerenciador de arquivos (${skill.displayDir})`)
                  .on_click((_e, cx) => {
                    runOpenSkillFolder(view, p, skill, cx);
                  })
                  .child(svg("mods/canvas/folder.svg").size(13).flex_none().text_color(t.muted)),
              ),
          );
      }),
    );
}
