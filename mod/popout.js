// Detached multi-monitor GPUI window lifecycle, bootstrap, active-space sync,
// and cross-window commands targeting the primary Herdr instance.
import * as fs from "fs/promises";
import { appHome, exec, home, notify, readTextFile, run, window as herdrWindow } from "herdr";

const POPOUT_LAYOUT_NAME = "canvas-window";
const POPOUT_DIR_SUFFIX = "-canvas-window";

function popoutCommand(action, args, timeout) {
  return exec("sh", [`${appHome()}/mods/canvas/canvas_desktop.sh`, action, ...args], { timeout });
}

function popoutFiles(action, args, timeout = 5000) {
  return exec("python3", [`${appHome()}/mods/canvas/canvas_popout.py`, action, ...args], { timeout });
}

export function popoutHomeFor(primaryHome) {
  const clean = String(primaryHome || `${home()}/.config/herdr-app`).replace(/\/+$/, "");
  if (clean.endsWith("/herdr-app")) {
    return `${clean.slice(0, -"/herdr-app".length)}/herdr-canvas-window`;
  }
  return `${clean}${POPOUT_DIR_SUFFIX}`;
}

export async function isPopoutRunning(popoutHome) {
  if (!popoutHome) return false;
  const res = await popoutCommand("status", [popoutHome], 2500).catch(() => null);
  return Boolean(res && res.code === 0);
}

export async function ensurePopoutWorkspace(primaryHome, popoutHome = popoutHomeFor(primaryHome)) {
  const res = await popoutFiles("prepare", [primaryHome, popoutHome, POPOUT_LAYOUT_NAME], 8000);
  if (res.code !== 0) {
    throw new Error(res.stderr?.trim() || "Falha ao preparar workspace da janela flutuante.");
  }
  return popoutHome;
}

export async function launchPopoutWindow(primaryHome, options = {}) {
  const popoutHome = await ensurePopoutWorkspace(primaryHome);
  const alreadyOpen = await isPopoutRunning(popoutHome);
  if (alreadyOpen) {
    // Best-effort focus on Hyprland; safe no-op elsewhere.
    await popoutCommand("focus", [], 2000).catch(() => {});
    notify({
      title: "Canvas já está desacoplado",
      body: "Janela flutuante ativa",
      level: "info",
      timeout: 2000,
    });
    return { ok: true, alreadyOpen: true, popoutHome };
  }

  const platform = herdrWindow?.()?.platform ?? "";
  const res = await popoutCommand("launch", [popoutHome, platform], 5000);
  if (res.code !== 0) {
    notify({
      title: "Não foi possível abrir janela do Canvas",
      body: res.stderr?.trim() || "Verifique se `herdr-app` está no PATH",
      level: "warning",
      timeout: 3000,
    });
    return { ok: false, alreadyOpen: false, popoutHome };
  }

  if (options.hideDockedPanel !== false) {
    run("layout.hide", { id: "panel" });
  }
  notify({
    title: "Canvas desacoplado",
    body: "Janela GPUI independente aberta — conectada ao space ativo",
    level: "info",
    timeout: 2400,
  });
  return { ok: true, alreadyOpen: false, popoutHome };
}

export async function runInMainWindow(primaryHome, command, args = null) {
  if (!primaryHome || !command) return { code: 1, stdout: "", stderr: "missing args" };
  const argv = [primaryHome, command];
  if (args) argv.push(JSON.stringify(args));
  return popoutCommand("do", argv, 4000).catch(() => ({ code: 1, stdout: "", stderr: "" }));
}

export async function redockToMainWindow(primaryHome) {
  if (primaryHome) {
    await runInMainWindow(primaryHome, "layout.show", { id: "panel" });
    await runInMainWindow(primaryHome, "layout.select", { stack: "panel-body", child: "canvas" });
  }
  run("window.close");
}

export async function readMainWindowActiveSpace(primaryHome) {
  if (!primaryHome) return null;
  const raw = await readTextFile(`${primaryHome}/view.json`).catch(() => null);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    const spaceId = typeof parsed?.active === "string" ? parsed.active : null;
    if (!spaceId) return null;
    const tabId = typeof parsed?.spaces?.[spaceId] === "string" ? parsed.spaces[spaceId] : null;
    const focusedPane =
      tabId && typeof parsed?.tabs?.[tabId]?.focused === "string"
        ? parsed.tabs[tabId].focused
        : null;
    return { spaceId, tabId, focusedPane };
  } catch {
    return null;
  }
}

export async function readMainWindowStatus(primaryHome) {
  if (!primaryHome) return null;
  const res = await popoutCommand("status", [primaryHome], 3000).catch(() => null);
  if (!res || res.code !== 0) return null;
  try {
    return JSON.parse(res.stdout || "null");
  } catch {
    return null;
  }
}

export function pasteTextToMainWindowTerminal(primaryHome, text, title, body, cx) {
  cx.spawn(async (cx) => {
    cx.write_to_clipboard(text);
    const status = await readMainWindowStatus(primaryHome);
    const targetPane = status?.focused_pane || null;
    if (targetPane) {
      await runInMainWindow(primaryHome, "pane.focus", { pane: targetPane });
      await cx.sleep(40);
    }
    const pasted = await runInMainWindow(primaryHome, "terminal.paste");
    if (pasted.code === 0) {
      notify({
        title,
        body: `${body} → janela principal`,
        level: "info",
        timeout: 2400,
      });
    } else {
      notify({
        title: `${title} (copiada)`,
        body: "Referência copiada para a área de transferência",
        level: "info",
        timeout: 2400,
      });
    }
  });
}

export function focusAgentInMainWindow(primaryHome, address, hasPane) {
  if (!primaryHome || !address) return;
  const cmd = hasPane ? "pane.focus" : "terminal.peek";
  runInMainWindow(primaryHome, cmd, { terminal: address }).catch(() => {});
}

let stagingSeq = 0;

// Atomic cross-home filesystem helpers for the detached window (whose fs/promises
// write root is ~/.config/herdr-canvas-window rather than ~/.config/herdr-app).
export async function writeExternalTextAtomic(filePath, content) {
  const stageDir = `${appHome()}/.canvas-staging`;
  await fs.mkdir(stageDir, { recursive: true });
  const stagePath = `${stageDir}/w-${Date.now()}-${++stagingSeq}.tmp`;
  await fs.writeFile(stagePath, String(content ?? ""), "utf8");
  const res = await popoutFiles("move", [stagePath, filePath]);
  if (res.code !== 0) {
    await fs.unlink(stagePath).catch(() => {});
    throw new Error(res.stderr?.trim() || `Falha ao salvar ${filePath}`);
  }
}

export async function mkdirExternal(dirPath) {
  const res = await popoutFiles("mkdir", [dirPath]);
  if (res.code !== 0) {
    throw new Error(res.stderr?.trim() || `Falha ao criar pasta ${dirPath}`);
  }
}

export async function copyExternalFile(source, destination) {
  const res = await popoutFiles("copy", [source, destination]);
  if (res.code !== 0) {
    throw new Error(res.stderr?.trim() || `Falha ao copiar ${source}`);
  }
}

export async function unlinkExternal(filePath) {
  await popoutFiles("unlink", [filePath]).catch(() => {});
}
