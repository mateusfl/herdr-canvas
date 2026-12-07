// Shared state, persistence, Markdown card sync, and right-drag bridge for Canvas.
import * as fs from "fs/promises";
import { appHome, home, spaces, panes, focused, agents, terminals, run, exec, readTextFile, closeOverlay, notify, setShared, shared, checking } from "herdr";
import {
  copyExternalFile,
  focusAgentInMainWindow,
  mkdirExternal,
  pasteTextToMainWindowTerminal,
  unlinkExternal,
  writeExternalTextAtomic,
} from "./popout.js";

export const DRAG_SYM = Symbol.for("herdr.canvas.drag.v1");
const STORE_SYM = Symbol.for("herdr.canvas.store.v1");

export const CARD_WIDTH = 264;
export const GRID_SNAP = 8;
export const CARD_GAP_X = 28;
export const CARD_GAP_Y = 28;
export const FLOW_GAP_X = 76;
export const FLOW_GAP_Y = 32;
export const COMPONENT_GAP_Y = 56;
export const FRAME_PAD_X = 24;
export const FRAME_PAD_TOP = 44;
export const FRAME_PAD_BOTTOM = 22;
const FRAME_MACRO_GAP_X = 96;
const FRAME_MACRO_GAP_Y = 64;
export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 1.6;
export const DEFAULT_LOOP_MAX = 5;
// Room above a block for the arc of its loop edge.
const LOOP_HEADROOM = 96;
// Extra height of the linked-agent row on a full-detail card.
const AGENT_ROW_HEIGHT = 22;

export function clampZoom(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 1;
  return Math.round(Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, n)) * 100) / 100;
}

export function snapGrid(value) {
  return Math.round(value / GRID_SNAP) * GRID_SNAP;
}

export const CARD_TYPES = [
  { key: "idea", label: "Idea", short: "IDEA", colorKey: "ansi2" },
  { key: "feature", label: "Feature", short: "FEAT", colorKey: "ansi4" },
  { key: "fix", label: "Fix", short: "FIX", colorKey: "ansi1" },
  { key: "task", label: "Task", short: "TASK", colorKey: "ansi6" },
  { key: "check", label: "Check", short: "CHECK", colorKey: "ansi5" },
];

// Ready-made mini-flows. Cards sit in columns (left to right); deps and loop refer to card indexes.
export const FLOW_TEMPLATES = [
  {
    id: "task-check-loop",
    label: "Task → Check (Loop)",
    cards: [
      { type: "task", title: "Implementar etapa", col: 0 },
      { type: "check", title: "Gate de qualidade", col: 1 },
    ],
    deps: [[0, 1]],
    loop: { gate: 1, entry: 0, until: "Checks e validação passando", maxIterations: 5 },
  },
  {
    id: "fix-check-loop",
    label: "Fix → Check (Loop)",
    cards: [
      { type: "fix", title: "Corrigir problema", col: 0 },
      { type: "check", title: "Validar correção", col: 1 },
    ],
    deps: [[0, 1]],
    loop: { gate: 1, entry: 0, until: "Bug resolvido sem regressões", maxIterations: 5 },
  },
  {
    id: "feature-parallel-check",
    label: "Feature → 2 Tasks → Check (Loop)",
    cards: [
      { type: "feature", title: "Definir contrato / escopo", col: 0 },
      { type: "task", title: "Implementar backend", col: 1 },
      { type: "task", title: "Implementar frontend", col: 1 },
      { type: "check", title: "Validação integrada E2E", col: 2 },
    ],
    deps: [[0, 1], [0, 2], [1, 3], [2, 3]],
    loop: { gate: 3, entry: 0, until: "Fluxo integrado validado", maxIterations: 5 },
  },
  {
    id: "parallel-round-check",
    label: "3 Tasks paralelas → Gate (Loop)",
    cards: [
      { type: "task", title: "Trilha A", col: 0 },
      { type: "task", title: "Trilha B", col: 0 },
      { type: "task", title: "Trilha C", col: 0 },
      { type: "check", title: "Gate QA + Revisão", col: 1 },
    ],
    deps: [[0, 3], [1, 3], [2, 3]],
    loop: { gate: 3, entry: 0, until: "Gate QA e revisão aprovados", maxIterations: 5 },
  },
  {
    id: "idea-feature-task",
    label: "Idea → Feature → Task",
    cards: [
      { type: "idea", title: "Explorar ideia", col: 0 },
      { type: "feature", title: "Especificar feature", col: 1 },
      { type: "task", title: "Implementar", col: 2 },
    ],
    deps: [[0, 1], [1, 2]],
  },
];

// Theme color keys a frame (named card group) can use.
export const FRAME_COLORS = [
  { key: "accent", label: "Accent" },
  { key: "ansi4", label: "Azul" },
  { key: "ansi2", label: "Verde" },
  { key: "ansi5", label: "Roxo" },
  { key: "ansi6", label: "Ciano" },
  { key: "ansi1", label: "Vermelho" },
];

export const CARD_STATUSES = [
  { key: "todo", label: "Todo" },
  { key: "doing", label: "Doing" },
  { key: "done", label: "Done" },
];

export const CARD_PRIORITIES = [
  { key: "low", label: "Low" },
  { key: "med", label: "Med" },
  { key: "high", label: "High" },
];

export function withAlpha(color, alphaHex) {
  if (!color || typeof color !== "string") return `#888888${alphaHex}`;
  const c = color.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(c)) return `${c}${alphaHex}`;
  if (/^#[0-9a-fA-F]{8}$/.test(c)) return `${c.slice(0, 7)}${alphaHex}`;
  if (/^#[0-9a-fA-F]{3}$/.test(c)) {
    return `#${c[1]}${c[1]}${c[2]}${c[2]}${c[3]}${c[3]}${alphaHex}`;
  }
  return c;
}

export function typeMeta(key) {
  return CARD_TYPES.find((item) => item.key === key) ?? CARD_TYPES[0];
}

export function statusMeta(key) {
  return CARD_STATUSES.find((item) => item.key === key) ?? CARD_STATUSES[0];
}

export function nextStatus(key) {
  if (key === "todo") return "doing";
  if (key === "doing") return "done";
  return "todo";
}

export function getDragState() {
  return (globalThis[DRAG_SYM] ??= {
    active: false,
    pending: false,
    kind: "card", // "card" | "skill"
    button: "right", // "left" | "right"
    cardId: null,
    code: "",
    title: "",
    type: "idea",
    spaceId: null,
    startPos: null,
    pos: null,
    targetPane: null,
    targetTerminal: null,
    targetLabel: "",
    paneBounds: new Map(),
  });
}

export function clearDragState() {
  const d = getDragState();
  d.active = false;
  d.pending = false;
  d.kind = "card";
  d.button = "right";
  d.cardId = null;
  d.code = "";
  d.title = "";
  d.spaceId = null;
  d.startPos = null;
  d.pos = null;
  d.targetPane = null;
  d.targetTerminal = null;
  d.targetLabel = "";
  d.paneBounds.clear();
}

function storeState() {
  return (globalThis[STORE_SYM] ??= {
    boards: new Map(),
    loading: new Set(),
    lastSelfWrite: new Map(),
    lastSelfBoardWrite: new Map(),
    waiters: new Set(),
    actions: [],
    history: new Map(),
    fullscreenOverlayId: null,
    rev: 0,
  });
}

const MAX_BOARD_HISTORY = 40;

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function historyStackFor(spaceId) {
  const st = storeState();
  st.history ??= new Map();
  let entry = st.history.get(spaceId);
  if (!entry) {
    entry = { undo: [], redo: [] };
    st.history.set(spaceId, entry);
  }
  return entry;
}

function makeBoardSnapshot(board, cardsOverride = null) {
  return {
    cards: cloneJson(cardsOverride ?? board.cards ?? []),
    edges: cloneJson(boardEdges(board)),
    frames: cloneJson(boardFrames(board)),
    nextNum: Number(board.nextNum) || 1,
  };
}

export function pushBoardHistory(board, cardsOverride = null) {
  if (!board?.spaceId || checking()) return;
  const stack = historyStackFor(board.spaceId);
  stack.undo.push(makeBoardSnapshot(board, cardsOverride));
  if (stack.undo.length > MAX_BOARD_HISTORY) {
    stack.undo.splice(0, stack.undo.length - MAX_BOARD_HISTORY);
  }
  stack.redo = [];
}

function cardMarkdownFingerprint(card) {
  return JSON.stringify([
    card.code,
    card.type,
    card.status,
    card.priority,
    Boolean(card.archived),
    card.title,
    card.body,
    card.images ?? [],
    card.agent?.terminal ?? "",
  ]);
}

async function applyBoardSnapshot(board, space, snapshot) {
  const prevCards = board.cards ?? [];
  const prevEdges = boardEdges(board);
  const prevById = new Map(prevCards.map((c) => [c.id, c]));
  const prevEdgesJson = JSON.stringify(prevEdges);
  const nextCards = cloneJson(snapshot.cards ?? []);
  const nextEdges = cloneJson(snapshot.edges ?? []);
  const nextById = new Map(nextCards.map((c) => [c.id, c]));
  const edgesChanged = JSON.stringify(nextEdges) !== prevEdgesJson;

  board.cards = nextCards;
  board.edges = nextEdges;
  // Snapshots taken before frames existed must not wipe them.
  if (snapshot.frames) board.frames = cloneJson(snapshot.frames);
  board.nextNum = Math.max(Number(board.nextNum) || 1, Number(snapshot.nextNum) || 1);
  wakeStoreListeners();

  const removed = prevCards.filter((c) => !nextById.has(c.id));
  const toSync = [];
  for (const c of nextCards) {
    const old = prevById.get(c.id);
    if (!old || edgesChanged || cardMarkdownFingerprint(old) !== cardMarkdownFingerprint(c)) {
      toSync.push(c);
    }
  }

  await Promise.all([
    saveBoard(board, space),
    ...removed.map((c) => removeCardMarkdown(board, c)),
    ...toSync.map((c) => syncCardMarkdown(board, c, space)),
  ]);
}

export async function undoBoard(space) {
  const board = getCachedBoard(space);
  if (!board || !space?.id || checking()) return false;
  const stack = historyStackFor(space.id);
  if (!stack.undo.length) return false;
  const prevSnap = stack.undo.pop();
  stack.redo.push(makeBoardSnapshot(board));
  if (stack.redo.length > MAX_BOARD_HISTORY) {
    stack.redo.splice(0, stack.redo.length - MAX_BOARD_HISTORY);
  }
  await applyBoardSnapshot(board, space, prevSnap);
  return true;
}

export async function redoBoard(space) {
  const board = getCachedBoard(space);
  if (!board || !space?.id || checking()) return false;
  const stack = historyStackFor(space.id);
  if (!stack.redo.length) return false;
  const nextSnap = stack.redo.pop();
  stack.undo.push(makeBoardSnapshot(board));
  if (stack.undo.length > MAX_BOARD_HISTORY) {
    stack.undo.splice(0, stack.undo.length - MAX_BOARD_HISTORY);
  }
  await applyBoardSnapshot(board, space, nextSnap);
  return true;
}

export function getFullscreenOverlayId() {
  return storeState().fullscreenOverlayId ?? null;
}

export function setFullscreenOverlayId(id) {
  const st = storeState();
  st.fullscreenOverlayId = id ?? null;
  wakeStoreListeners();
}

export function enqueuePanelAction(action) {
  const st = storeState();
  (st.actions ??= []).push(action);
  wakeStoreListeners();
}

export function drainPanelActions() {
  const st = storeState();
  if (!st.actions?.length) return [];
  return st.actions.splice(0, st.actions.length);
}

export function nextStoreChange() {
  const st = storeState();
  st.waiters ??= new Set();
  return new Promise((resolve) => {
    st.waiters.add(resolve);
  });
}

export function wakeStoreListeners() {
  const st = storeState();
  if (!st.waiters?.size) return;
  const list = [...st.waiters];
  st.waiters.clear();
  for (const resolve of list) resolve();
}

export function bumpCanvasRev() {
  const st = storeState();
  const cur = Number(shared("canvas.rev")) || 0;
  st.rev = Math.max(st.rev || 0, cur) + 1;
  wakeStoreListeners();
  if (!checking()) {
    setShared("canvas.rev", st.rev);
  }
}

export function slugify(text, fallback = "space") {
  const clean = String(text ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return clean || fallback;
}

export function spaceKey(spaceId) {
  return String(spaceId ?? "default").replace(/[^a-zA-Z0-9._-]/g, "_");
}

export function setPrimaryAppHome(path) {
  const st = storeState();
  st.primaryAppHome = path ? String(path).replace(/\/+$/, "") : null;
}

export function getPrimaryAppHome() {
  return storeState().primaryAppHome || appHome();
}

export function setDetachedWindow(flag) {
  storeState().detachedWindow = Boolean(flag);
}

export function isDetachedWindow() {
  return Boolean(storeState().detachedWindow);
}

export async function ensureCanvasDir(dirPath) {
  if (isDetachedWindow()) {
    await mkdirExternal(dirPath);
    return;
  }
  await fs.mkdir(dirPath, { recursive: true });
}

async function writeCanvasTextFile(filePath, content) {
  if (isDetachedWindow()) {
    await writeExternalTextAtomic(filePath, content);
    return;
  }
  await fs.writeFile(filePath, content, "utf8");
}

async function unlinkCanvasFile(filePath) {
  if (isDetachedWindow()) {
    await unlinkExternal(filePath);
    return;
  }
  await fs.unlink(filePath);
}

export function boardsDir() {
  return `${getPrimaryAppHome()}/data/canvas/boards`;
}

export function cardsRootDir() {
  return `${getPrimaryAppHome()}/data/canvas/cards`;
}

export function boardFilePath(spaceId) {
  return `${boardsDir()}/${spaceKey(spaceId)}.json`;
}

export function cardDirForBoard(board) {
  return `${cardsRootDir()}/${board.spaceSlug}`;
}

export function cardMarkdownPath(board, card) {
  return `${cardDirForBoard(board)}/${card.code}.md`;
}

function remoteSpace(space) {
  if (!space?.machine || !space.id?.startsWith(`${space.machine}/`)) return null;
  return { machine: space.machine, id: space.id.slice(space.machine.length + 1) };
}

function remoteBoard(board) {
  return typeof board?.spaceId === "string" && board.spaceId.includes("/");
}

const CLI_DISCOVERY_PATH = "mods/canvas/canvas_discovery.py";

async function remoteBridge(space, action, extra = []) {
  const remote = remoteSpace(space);
  if (!remote) throw new Error("Identidade do space remoto inválida.");
  // Discovery runs on the remote host, where the CLI's path is not yet known.
  const discovery = await readTextFile(`${appHome()}/${CLI_DISCOVERY_PATH}`);
  if (!discovery) throw new Error("Auxiliar de descoberta ausente. Reinstale o mod Herdr Canvas.");
  const res = await exec("python3", ["-c", discovery, "bridge", action, remote.id,
    space.name || remote.id, space.folder || "", ...extra], { on: remote.machine, timeout: 15000 });
  if (res.code !== 0) throw new Error(res.stderr || "CLI remota indisponível ou incompatível.");
  const reply = JSON.parse(res.stdout);
  if (reply.protocol !== 1) throw new Error("Versão da CLI remota incompatível.");
  return reply;
}

async function localBridge(space, action, extra = []) {
  const appRoot = getPrimaryAppHome();
  const res = await exec("python3", [`${appRoot}/${CLI_DISCOVERY_PATH}`, "--app-home", appRoot, "bridge", action,
    space.id, space.name || space.id, space.folder || "", ...extra], { timeout: 15000 });
  if (res.code !== 0) throw new Error(res.stderr || "CLI local indisponível ou incompatível.");
  const reply = JSON.parse(res.stdout);
  if (reply.protocol !== 1) throw new Error("Versão da CLI local incompatível.");
  return reply;
}

function makeTransferToken() {
  let token = Date.now().toString(36);
  while (token.length < 24) {
    token += Math.random().toString(36).slice(2);
  }
  return token.slice(0, 48);
}

async function commitRemoteBoard(space, revision, snapshot, bridge = remoteBridge) {
  if (encodeURIComponent(snapshot).length <= 100000) {
    return bridge(space, "put", [revision, snapshot]);
  }
  if (bridge === localBridge) {
    const token = makeTransferToken();
    const stagingDir = `${getPrimaryAppHome()}/data/canvas/staging`;
    const stagingFile = `${stagingDir}/${token}`;
    await ensureCanvasDir(stagingDir);
    await writeCanvasTextFile(stagingFile, snapshot);
    try {
      return await localBridge(space, "put", [revision, `@${token}`]);
    } finally {
      await unlinkCanvasFile(stagingFile).catch(() => {});
    }
  }
  return stageRemoteString(space, snapshot, (token) => bridge(space, "put", [revision, `@${token}`]), bridge);
}

async function stageRemoteString(space, data, consume, bridge = remoteBridge) {
  const token = makeTransferToken();
  await bridge(space, "begin", [token]);
  try {
    let part = "";
    for (const character of data) {
      part += character;
      if (part.length >= 16000) {
        await bridge(space, "append", [token, part]);
        part = "";
      }
    }
    if (part) await bridge(space, "append", [token, part]);
    return await consume(token);
  } finally {
    await bridge(space, "discard", [token]).catch(() => {});
  }
}

async function uploadRemoteImage(space, image) {
  try {
    const result = await exec("python3", [canvasImagesScriptPath(), "encode", image.absPath], { timeout: 10000 });
    if (result.code !== 0) throw new Error(result.stderr || "Falha ao ler imagem.");
    const reply = await stageRemoteString(space, result.stdout.trim(), (token) =>
      remoteBridge(space, "image-store", [token, JSON.stringify({ filename: image.filename, num: image.num })]));
    return reply.image;
  } finally {
    await unlinkCanvasFile(image.absPath).catch(() => {});
  }
}

export async function refreshRemoteBoard(space) {
  if (!remoteSpace(space) || checking()) return false;
  const st = storeState();
  st.remotePending ??= new Map();
  if (st.remotePending.has(space.id)) return false;
  try {
    const reply = await remoteBridge(space, "get");
    if (st.remotePending.has(space.id)) return false;
    (st.remoteAppHomes ??= new Map()).set(space.id, reply.appHome || "~/.config/herdr-app");
    if (reply.revision === "missing") {
      try {
        const legacyPath = boardFilePath(space.id);
        const legacyText = await readTextFile(legacyPath).catch(() => fs.readFile(legacyPath, "utf8"));
        const old = legacyText === null ? null : JSON.parse(legacyText);
        if (old?.cards?.length || old?.edges?.length || old?.frames?.length) {
          st.remoteRevisions?.delete(space.id);
          if (!st.remoteLegacy?.has(space.id)) {
            (st.remoteLegacy ??= new Set()).add(space.id);
            notify({ title: "Board local anterior encontrado", body: `Use herdr-canvas migrate --space ${space.id} para conferir a migração.`, level: "error" });
          }
          return false;
        }
      } catch (err) {
        const message = String(err?.message ?? err);
        throw new Error(`Não foi possível ler o board local anterior: ${message}. Confira com herdr-canvas migrate --space ${space.id}.`);
      }
    }
    st.remoteErrors?.delete(space.id);
    st.remoteRevisions ??= new Map();
    if (st.remoteRevisions.get(space.id) === reply.revision) return false;
    reply.board.spaceId = space.id;
    st.remoteRevisions.set(space.id, reply.revision);
    (st.remoteObjectRevisions ??= new WeakMap()).set(reply.board, reply.revision);
    st.boards.set(space.id, reply.board);
    wakeStoreListeners();
    return true;
  } catch (err) {
    st.remoteRevisions?.delete(space.id);
    if (!st.remoteErrors?.has(space.id)) {
      (st.remoteErrors ??= new Set()).add(space.id);
      notify({ title: "Canvas remoto indisponível", body: String(err?.message ?? err), level: "error" });
    }
    return false;
  }
}

export function canvasImagesScriptPath() {
  return `${getPrimaryAppHome()}/mods/canvas/canvas_images.py`;
}

export async function pasteImageFromClipboard(board, space, prefix, num) {
  if (!board || checking()) return { ok: false, error: "Board indisponível." };
  try {
    const res = await exec(
      "python3",
      [
        canvasImagesScriptPath(),
        "paste",
        "--app-home",
        getPrimaryAppHome(),
        "--space-slug",
        remoteBoard(board) ? "remote-uploads" : (board.spaceSlug || "space"),
        "--space-folder",
        space?.folder || "",
        "--prefix",
        prefix || "card",
        "--num",
        String(num || 1),
      ],
      { timeout: 8000 },
    );
    const parsed = JSON.parse((res?.stdout || "").trim() || "{}");
    if (parsed.ok && remoteBoard(board)) parsed.image = await uploadRemoteImage(space, parsed.image);
    return parsed.ok ? parsed : { ok: false, error: parsed.error || "Nenhuma imagem na área de transferência." };
  } catch (err) {
    return { ok: false, error: String(err?.message ?? err) };
  }
}

export async function attachImageFiles(board, space, prefix, num, paths) {
  if (!board || !paths?.length || checking()) return { ok: false, images: [], errors: [] };
  try {
    const res = await exec(
      "python3",
      [
        canvasImagesScriptPath(),
        "attach",
        "--app-home",
        getPrimaryAppHome(),
        "--space-slug",
        remoteBoard(board) ? "remote-uploads" : (board.spaceSlug || "space"),
        "--space-folder",
        space?.folder || "",
        "--prefix",
        prefix || "card",
        "--num",
        String(num || 1),
        ...paths,
      ],
      { timeout: 10000 },
    );
    const parsed = JSON.parse((res?.stdout || "").trim() || "{}");
    if (remoteBoard(board) && parsed.images?.length) {
      const uploaded = [];
      const errors = parsed.errors ?? [];
      for (const im of parsed.images) {
        try { uploaded.push(await uploadRemoteImage(space, im)); }
        catch (err) { errors.push(String(err?.message ?? err)); }
      }
      parsed.images = uploaded;
      parsed.errors = errors;
      parsed.ok = uploaded.length > 0;
    }
    return {
      ok: Boolean(parsed.ok),
      images: Array.isArray(parsed.images) ? parsed.images : [],
      errors: Array.isArray(parsed.errors) ? parsed.errors : [],
    };
  } catch (err) {
    return { ok: false, images: [], errors: [String(err?.message ?? err)] };
  }
}

async function mirrorDetachedPreview(path) {
  if (!isDetachedWindow() || !path.startsWith("data/canvas/") || path.split("/").includes("..")) return;
  // Herdr resolves image assets from the app home of the window rendering them.
  await copyExternalFile(`${getPrimaryAppHome()}/${path}`, `${appHome()}/${path}`);
}

export async function ensureImagePreview(board, img) {
  if (remoteBoard(board)) {
    const space = spaces().find((s) => s.id === board.spaceId);
    const card = board.cards?.find((c) => (c.images ?? []).some((i) => i.filename === img?.filename));
    if (!space || !card || !/^[a-zA-Z0-9_.-]+$/.test(img?.filename || "")) return null;
    let tmp = null;
    try {
      const result = await remoteBridge(space, "image", [card.code, img.filename]);
      const rel = `data/canvas/remote-previews/${encodeURIComponent(space.id)}/${img.filename}`;
      const target = `${getPrimaryAppHome()}/${rel}`;
      tmp = `${target}.${Math.random().toString(36).slice(2)}.base64`;
      await ensureCanvasDir(target.slice(0, target.lastIndexOf("/")));
      await writeCanvasTextFile(tmp, result.data);
      const saved = await exec("python3", [canvasImagesScriptPath(), "decode", tmp, target], { timeout: 10000 });
      if (saved.code !== 0) throw new Error(saved.stderr);
      await mirrorDetachedPreview(rel);
      return rel;
    } catch {
      if (tmp) await unlinkCanvasFile(tmp).catch(() => {});
      return null;
    }
  }
  if (!board || !img?.absPath || !img?.filename || checking()) return img?.previewPath ?? null;
  try {
    const res = await exec(
      "python3",
      [
        canvasImagesScriptPath(),
        "sync-preview",
        "--app-home",
        getPrimaryAppHome(),
        "--space-slug",
        board.spaceSlug || "space",
        "--src",
        img.absPath,
        "--filename",
        img.filename,
      ],
      { timeout: 5000 },
    );
    const parsed = JSON.parse((res?.stdout || "").trim() || "{}");
    if (parsed.ok && parsed.previewPath) {
      await mirrorDetachedPreview(parsed.previewPath);
      img.previewPath = parsed.previewPath;
      return parsed.previewPath;
    }
  } catch {
    // Best-effort preview mirror.
  }
  return isDetachedWindow() ? null : img?.previewPath ?? null;
}

export async function removeImageFiles(images, keepPaths = null, board = null) {
  if (remoteBoard(board)) {
    const space = spaces().find((s) => s.id === board.spaceId);
    if (!space) return;
    for (const img of images ?? []) {
      if (!keepPaths?.has(img.absPath) && img.filename) {
        await remoteBridge(space, "image-remove", [img.filename]).catch(() => {});
      }
    }
    return;
  }
  if (!images?.length || checking()) return;
  const root = getPrimaryAppHome();
  const toDelete = new Set();
  for (const img of images) {
    if (!img) continue;
    if (img.absPath && !keepPaths?.has(img.absPath)) {
      toDelete.add(img.absPath);
    }
    if (img.previewPath && !keepPaths?.has(img.previewPath)) {
      const fullPreview = `${root}/${img.previewPath}`;
      if (!keepPaths?.has(fullPreview)) toDelete.add(fullPreview);
    }
  }
  for (const file of toDelete) {
    await unlinkCanvasFile(file).catch(() => {});
  }
}

export function displayPath(absPath) {
  const h = home();
  return absPath.startsWith(h + "/") ? "~" + absPath.slice(h.length) : absPath;
}

export function formatCardReference(board, card) {
  const mdPath = remoteBoard(board)
    ? `${storeState().remoteAppHomes?.get(board.spaceId) || "~/.config/herdr-app"}/data/canvas/cards/${board.spaceSlug}/${card.code}.md`
    : displayPath(cardMarkdownPath(board, card));
  const cleanTitle = String(card.title || "Untitled").replace(/\s+/g, " ").trim();
  const safeTitle = cleanTitle.replace(/"/g, "'");
  return `[card #${card.code} · ${card.type} · "${safeTitle}" · ${mdPath}] `;
}

export function formatSkillReference(space, skill = null) {
  const slug = skill?.id || "herdr-canvas";
  const skillPath = skill?.displayFile || `~/.agents/skills/${slug}/SKILL.md`;
  if (slug === "herdr-canvas") {
    if (space?.id) {
      const safeName = String(space.name || space.id).replace(/"/g, "'");
      const id = remoteSpace(space)?.id || space.id;
      return `[herdr-canvas-skill · space: "${safeName}" (${id}) · ${skillPath}] `;
    }
    return `[herdr-canvas-skill · ${skillPath}] `;
  }
  return `[skill ${slug} · ${skillPath}] `;
}

function yamlQuote(value) {
  const s = String(value ?? "").replace(/\r?\n/g, " ").trim();
  return JSON.stringify(s);
}

export function renderCardMarkdown(board, card, space) {
  const deps = incomingCards(board, card.id).map((c) => c.code);
  const blocks = outgoingCards(board, card.id).map((c) => c.code);
  const images = Array.isArray(card.images) ? card.images : [];
  const loops = computeCardLoops(board, card.id);
  const lines = [
    "---",
    `id: ${card.code}`,
    `type: ${card.type}`,
    `status: ${card.status}`,
    `priority: ${card.priority || "med"}`,
    `space: ${space?.name || board.spaceName || board.spaceId}`,
  ];
  if (space?.folder) lines.push(`folder: ${space.folder}`);
  if (card.archived) lines.push(`archived: true`);
  if (card.agent?.terminal) lines.push(`agent: ${card.agent.terminal}`);
  if (deps.length) lines.push(`depends_on: [${deps.join(", ")}]`);
  if (blocks.length) lines.push(`blocks: [${blocks.join(", ")}]`);
  if (loops.length) {
    lines.push("loops:");
    for (const lp of loops) {
      lines.push(`  - id: ${lp.id}`);
      lines.push(`    role: ${lp.role}`);
      lines.push(`    nodes: [${lp.nodes.join(", ")}]`);
      lines.push(`    entry: ${lp.entry}`);
      lines.push(`    gate: ${lp.gate}`);
      if (lp.until) lines.push(`    until: ${yamlQuote(lp.until)}`);
      lines.push(`    iteration: ${lp.iteration}`);
      lines.push(`    max_iterations: ${lp.maxIterations}`);
      if (lp.passed) lines.push(`    passed: true`);
      if (lp.role === "entry") {
        lines.push(`    reentry_from: ${lp.gate}`);
        if (lp.next.length) lines.push(`    next: [${lp.next.join(", ")}]`);
      } else if (lp.role === "step") {
        if (lp.next.length) lines.push(`    next: [${lp.next.join(", ")}]`);
      } else if (lp.role === "gate") {
        lines.push(`    on_fail: ${lp.entry}`);
        lines.push(`    on_pass: [${lp.onPass.join(", ")}]`);
      }
    }
  }
  if (images.length) {
    lines.push(`images: [${images.map((im) => im.relPath || im.absPath).join(", ")}]`);
  }
  lines.push(`updated: ${card.updatedAt || new Date().toISOString()}`);
  lines.push("---", "", `# ${card.title || "Untitled"}`, "");
  if (card.body?.trim()) {
    lines.push(card.body.trimEnd(), "");
  }
  if (images.length) {
    lines.push("<!-- canvas-images -->");
    for (const im of images) {
      const target = im.absPath || im.relPath;
      const titleSuffix = im.relPath && im.relPath !== target ? ` "${im.relPath}"` : "";
      lines.push(`[imagem ${im.num}]: ${target}${titleSuffix}`);
    }
    lines.push("");
  }
  const loopsWithHistory = loops.filter((lp) => lp.history.length > 0);
  if (loopsWithHistory.length) {
    lines.push("<!-- canvas-loop-log -->");
    for (const lp of loopsWithHistory) {
      lines.push(`## Histórico do loop (${lp.id})`);
      for (const h of lp.history) {
        const stamp = String(h.at || "").replace("T", " ").slice(0, 16);
        const reopened = Array.isArray(h.reopened) && h.reopened.length
          ? ` [reabertos: ${h.reopened.map((c) => `#${c}`).join(", ")}]`
          : "";
        const reason = h.reason ? `: ${h.reason}` : "";
        lines.push(`- Iteração ${h.iteration} → ${h.nextIteration}${stamp ? ` (${stamp})` : ""}${reopened}${reason}`);
      }
      lines.push("");
    }
  }
  return lines.join("\n");
}

export function parseCardMarkdown(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text ?? "");
  if (!match) return null;
  const meta = {};
  for (const line of match[1].split(/\r?\n/)) {
    if (/^\s/.test(line)) continue;
    const sep = line.indexOf(":");
    if (sep <= 0) continue;
    meta[line.slice(0, sep).trim()] = line.slice(sep + 1).trim();
  }
  let rest = match[2].replace(/^\r?\n+/, "");
  let title = null;
  const heading = /^#\s+([^\r\n]+)(?:\r?\n([\s\S]*))?$/.exec(rest);
  if (heading) {
    title = heading[1].trim();
    rest = (heading[2] ?? "").replace(/^\r?\n+/, "");
  }
  rest = rest.replace(/\r?\n?<!-- canvas-(?:images|loop-log) -->[\s\S]*$/, "");
  const agent = String(meta.agent ?? "").replace(/^["']|["']$/g, "").trim();
  return {
    code: meta.id || null,
    agent: agent && agent !== "null" && agent !== "~" ? agent : null,
    type: CARD_TYPES.some((t) => t.key === meta.type) ? meta.type : null,
    status: CARD_STATUSES.some((s) => s.key === meta.status) ? meta.status : null,
    priority: CARD_PRIORITIES.some((p) => p.key === meta.priority) ? meta.priority : null,
    archived: meta.archived === "true" ? true : meta.archived === "false" ? false : null,
    title,
    body: rest.trimEnd(),
  };
}

export function checklistProgress(body) {
  if (!body) return null;
  const matches = body.match(/^\s*[-*]\s+\[([ xX])\]/gm);
  if (!matches?.length) return null;
  const done = matches.filter((m) => /\[[xX]\]/.test(m)).length;
  return { done, total: matches.length };
}

function defaultBoard(space) {
  const id = space?.id ?? "default";
  const name = space?.name ?? "Space";
  const baseSlug = slugify(name, "space");
  const suffix = spaceKey(id).slice(-4);
  return {
    version: 1,
    spaceId: id,
    spaceName: name,
    spaceSlug: `${baseSlug}-${suffix}`,
    nextNum: 1,
    pan: { x: 0, y: 0 },
    zoom: 1,
    autoFlow: false,
    cards: [],
    edges: [],
    frames: [],
  };
}

export function boardEdges(board) {
  if (!board) return [];
  if (!Array.isArray(board.edges)) board.edges = [];
  return board.edges;
}

export function boardFrames(board) {
  if (!board) return [];
  if (!Array.isArray(board.frames)) board.frames = [];
  return board.frames;
}

export function isLoopEdge(edge) {
  return edge?.kind === "loop";
}

export function depEdges(board) {
  return boardEdges(board).filter((e) => !isLoopEdge(e));
}

export function loopEdges(board) {
  return boardEdges(board).filter((e) => isLoopEdge(e));
}

export function nextLoopCode(board) {
  const used = new Set(loopEdges(board).map((e) => String(e.loopId || "").toUpperCase()));
  let n = 1;
  while (used.has(`L-${String(n).padStart(2, "0")}`)) n += 1;
  return `L-${String(n).padStart(2, "0")}`;
}

export function hasDepPath(board, startId, targetId) {
  if (!board || !startId || !targetId) return false;
  if (startId === targetId) return true;
  const adj = new Map();
  for (const e of depEdges(board)) {
    if (!adj.has(e.from)) adj.set(e.from, []);
    adj.get(e.from).push(e.to);
  }
  const seen = new Set([startId]);
  const q = [startId];
  while (q.length) {
    const cur = q.shift();
    for (const nxt of adj.get(cur) ?? []) {
      if (nxt === targetId) return true;
      if (!seen.has(nxt)) {
        seen.add(nxt);
        q.push(nxt);
      }
    }
  }
  return false;
}

const BOARD_INDEX_CACHE = new WeakMap();

function boardIndexSignature(board) {
  const cards = board?.cards ?? [];
  const edges = board?.edges ?? [];
  let sig = `${cards.length}:${edges.length}|`;
  for (let i = 0; i < cards.length; i++) {
    const c = cards[i];
    sig += `${c.id},${c.code},${c.status},${c.archived ? 1 : 0},${c.title?.length ?? 0},${c.body?.length ?? 0},${c.updatedAt ?? ""},${c.agent?.terminal ?? ""};`;
  }
  sig += "|";
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i];
    sig += `${e.id},${e.from},${e.to},${e.kind ?? ""},${e.loopId ?? ""},${e.iteration ?? 1},${e.maxIterations ?? ""},${e.passed ? 1 : 0},${e.until ?? ""},${e.history?.length ?? 0};`;
  }
  return sig;
}

function walkGraph(starts, adj) {
  const seen = new Set(starts);
  const q = [...seen];
  let head = 0;
  while (head < q.length) {
    const u = q[head++];
    const next = adj.get(u);
    if (!next) continue;
    for (let i = 0; i < next.length; i++) {
      const v = next[i];
      if (!seen.has(v)) {
        seen.add(v);
        q.push(v);
      }
    }
  }
  return seen;
}

function computeLoopNodesWithAdj(byId, fwdAdj, revAdj, edge) {
  const entryId = edge?.to;
  const gateId = edge?.from;
  if (!entryId || !gateId || !byId.has(entryId) || !byId.has(gateId)) return [];

  const fwd = walkGraph([entryId], fwdAdj);
  const bwd = walkGraph([gateId], revAdj);
  const inCycle = new Set([entryId, gateId]);
  for (const id of fwd) {
    if (bwd.has(id)) inCycle.add(id);
  }

  // Order cycle nodes topologically from entry -> steps -> gate.
  const dist = new Map([[entryId, 0]]);
  const q = [entryId];
  let head = 0;
  while (head < q.length) {
    const u = q[head++];
    const du = dist.get(u) ?? 0;
    const next = fwdAdj.get(u);
    if (!next) continue;
    for (let i = 0; i < next.length; i++) {
      const v = next[i];
      if (!inCycle.has(v)) continue;
      if ((dist.get(v) ?? -1) < du + 1) {
        dist.set(v, du + 1);
        q.push(v);
      }
    }
  }
  const orderedIds = [...inCycle].sort((a, b) => {
    if (a === entryId) return -1;
    if (b === entryId) return 1;
    if (a === gateId) return 1;
    if (b === gateId) return -1;
    const da = dist.get(a) ?? 1;
    const db = dist.get(b) ?? 1;
    if (da !== db) return da - db;
    return (byId.get(a)?.code ?? "").localeCompare(byId.get(b)?.code ?? "");
  });
  return orderedIds.map((id) => byId.get(id)).filter(Boolean);
}

export function getBoardGraphIndex(board) {
  if (!board) {
    return {
      byId: new Map(),
      deps: [],
      loops: [],
      fwdAdj: new Map(),
      revAdj: new Map(),
      loopNodesByEdgeId: new Map(),
      loopsByCardId: new Map(),
      blockersByCardId: new Map(),
      checklistByCardId: new Map(),
      bodyPreviewByCardId: new Map(),
      estHeightByCardId: new Map(),
    };
  }
  const sig = boardIndexSignature(board);
  const cached = BOARD_INDEX_CACHE.get(board);
  if (cached && cached.sig === sig) return cached.index;

  const cards = board.cards ?? [];
  const edges = boardEdges(board);
  const byId = new Map();
  const checklistByCardId = new Map();
  const bodyPreviewByCardId = new Map();
  const estHeightByCardId = new Map();

  for (let i = 0; i < cards.length; i++) {
    const c = cards[i];
    byId.set(c.id, c);
    checklistByCardId.set(c.id, checklistProgress(c.body));
    const preview = cleanBodyPreview(c.body ?? "", 115);
    bodyPreviewByCardId.set(c.id, preview);
    const title = (c.title ?? "").trim();
    const titleLines = Math.min(5, Math.max(1, wrapLineCount(title || "Card", 25)));
    const bodyLines = preview ? Math.min(6, wrapLineCount(preview, 30)) : 0;
    const agentH = c.agent?.terminal ? AGENT_ROW_HEIGHT : 0;
    estHeightByCardId.set(c.id, 88 + titleLines * 20 + (bodyLines ? bodyLines * 17 + 8 : 0) + agentH);
  }

  const deps = [];
  const loops = [];
  const fwdAdj = new Map();
  const revAdj = new Map();
  const blockersByCardId = new Map();

  for (let i = 0; i < edges.length; i++) {
    const e = edges[i];
    if (isLoopEdge(e)) {
      loops.push(e);
      continue;
    }
    deps.push(e);
    const fromCard = byId.get(e.from);
    const toCard = byId.get(e.to);
    if (!fromCard || !toCard || e.from === e.to) continue;
    let outList = fwdAdj.get(e.from);
    if (!outList) { outList = []; fwdAdj.set(e.from, outList); }
    outList.push(e.to);
    let inList = revAdj.get(e.to);
    if (!inList) { inList = []; revAdj.set(e.to, inList); }
    inList.push(e.from);
    if (!fromCard.archived && fromCard.status !== "done") {
      let bl = blockersByCardId.get(e.to);
      if (!bl) { bl = []; blockersByCardId.set(e.to, bl); }
      bl.push(fromCard);
    }
  }

  const loopNodesByEdgeId = new Map();
  const loopsByCardId = new Map();

  for (let i = 0; i < loops.length; i++) {
    const edge = loops[i];
    const cycleCards = computeLoopNodesWithAdj(byId, fwdAdj, revAdj, edge);
    loopNodesByEdgeId.set(edge.id, cycleCards);
    if (!cycleCards.length) continue;
    const entryCard = byId.get(edge.to);
    const gateCard = byId.get(edge.from);
    if (!entryCard || !gateCard) continue;
    const cycleIds = new Set(cycleCards.map((c) => c.id));
    const nodeCodes = cycleCards.map((c) => c.code);
    const gateOut = fwdAdj.get(gateCard.id) ?? [];
    const onPass = [];
    for (let j = 0; j < gateOut.length; j++) {
      if (!cycleIds.has(gateOut[j])) {
        const code = byId.get(gateOut[j])?.code;
        if (code) onPass.push(code);
      }
    }
    const baseMeta = {
      id: edge.loopId || "L-01",
      edgeId: edge.id,
      nodes: nodeCodes,
      entry: entryCard.code,
      gate: gateCard.code,
      until: String(edge.until || "").trim(),
      iteration: Math.max(1, Number(edge.iteration) || 1),
      maxIterations: Math.max(1, Number(edge.maxIterations) || DEFAULT_LOOP_MAX),
      passed: Boolean(edge.passed || gateCard.status === "done"),
      onPass,
      history: Array.isArray(edge.history) ? edge.history : [],
    };
    for (let j = 0; j < cycleCards.length; j++) {
      const c = cycleCards[j];
      const role = c.id === entryCard.id ? "entry" : c.id === gateCard.id ? "gate" : "step";
      const out = fwdAdj.get(c.id) ?? [];
      const next = [];
      for (let k = 0; k < out.length; k++) {
        if (cycleIds.has(out[k])) {
          const code = byId.get(out[k])?.code;
          if (code) next.push(code);
        }
      }
      let list = loopsByCardId.get(c.id);
      if (!list) { list = []; loopsByCardId.set(c.id, list); }
      list.push({ ...baseMeta, role, next });
    }
  }

  const index = {
    byId,
    deps,
    loops,
    fwdAdj,
    revAdj,
    loopNodesByEdgeId,
    loopsByCardId,
    blockersByCardId,
    checklistByCardId,
    bodyPreviewByCardId,
    estHeightByCardId,
  };
  BOARD_INDEX_CACHE.set(board, { sig, index });
  return index;
}

export function computeLoopNodes(board, edge) {
  if (!board || !edge) return [];
  const idx = getBoardGraphIndex(board);
  if (idx.loopNodesByEdgeId.has(edge.id)) {
    return idx.loopNodesByEdgeId.get(edge.id);
  }
  const fwdAdj = new Map();
  const revAdj = new Map();
  for (const e of idx.deps) {
    if (!idx.byId.has(e.from) || !idx.byId.has(e.to) || e.from === e.to) continue;
    if (!fwdAdj.has(e.from)) fwdAdj.set(e.from, []);
    fwdAdj.get(e.from).push(e.to);
    if (!revAdj.has(e.to)) revAdj.set(e.to, []);
    revAdj.get(e.to).push(e.from);
  }
  return computeLoopNodesWithAdj(idx.byId, fwdAdj, revAdj, edge);
}

export function computeCardLoops(board, cardId) {
  if (!board || !cardId) return [];
  return getBoardGraphIndex(board).loopsByCardId.get(cardId) ?? [];
}

// Everything the seed card(s) depend on (upstream), unblock (downstream) or share a loop with.
export function computeImpactChain(board, seedCardIds) {
  const idx = getBoardGraphIndex(board);
  const requested = typeof seedCardIds === "string" ? [seedCardIds] : [...(seedCardIds ?? [])];
  const seeds = new Set(requested.filter((id) => idx.byId.has(id)));
  const reachUp = walkGraph(seeds, idx.revAdj);
  const reachDown = walkGraph(seeds, idx.fwdAdj);
  const upstream = new Set([...reachUp].filter((id) => !seeds.has(id)));
  const downstream = new Set([...reachDown].filter((id) => !seeds.has(id)));
  const allNodes = new Set([...seeds, ...upstream, ...downstream]);

  const loopEdgeIds = new Set();
  const cycles = [];
  for (const loop of idx.loops) {
    const cycle = idx.loopNodesByEdgeId.get(loop.id) ?? [];
    if (!cycle.some((c) => seeds.has(c.id))) continue;
    const cycleIds = new Set(cycle.map((c) => c.id));
    loopEdgeIds.add(loop.id);
    cycles.push(cycleIds);
    for (const id of cycleIds) allNodes.add(id);
  }

  const edgeIds = new Set();
  const upstreamEdgeIds = new Set();
  const downstreamEdgeIds = new Set();
  for (const e of idx.deps) {
    if (e.from === e.to || !idx.byId.has(e.from) || !idx.byId.has(e.to)) continue;
    const isUp = reachUp.has(e.to);
    const isDown = reachDown.has(e.from);
    if (isUp) upstreamEdgeIds.add(e.id);
    if (isDown) downstreamEdgeIds.add(e.id);
    if (isUp || isDown || cycles.some((ids) => ids.has(e.from) && ids.has(e.to))) edgeIds.add(e.id);
  }

  return { seeds, upstream, downstream, allNodes, edgeIds, upstreamEdgeIds, downstreamEdgeIds, loopEdgeIds };
}

export function incomingCards(board, cardId) {
  if (!board) return [];
  const idx = getBoardGraphIndex(board);
  return idx.deps
    .filter((e) => e.to === cardId)
    .map((e) => idx.byId.get(e.from))
    .filter(Boolean);
}

export function outgoingCards(board, cardId) {
  if (!board) return [];
  const idx = getBoardGraphIndex(board);
  return idx.deps
    .filter((e) => e.from === cardId)
    .map((e) => idx.byId.get(e.to))
    .filter(Boolean);
}

export function blockingCards(board, cardId) {
  if (!board || !cardId) return [];
  return getBoardGraphIndex(board).blockersByCardId.get(cardId) ?? [];
}

export function getCachedBoard(space) {
  if (!space?.id) return null;
  const st = storeState();
  let board = st.boards.get(space.id);
  if (!board) {
    board = defaultBoard(space);
    st.boards.set(space.id, board);
  }
  return board;
}

export function getBoardById(spaceId) {
  const space = spaces().find((s) => s.id === spaceId);
  const st = storeState();
  if (st.boards.has(spaceId)) return st.boards.get(spaceId);
  if (space) return getCachedBoard(space);
  return null;
}

export async function loadBoard(space) {
  if (!space?.id) return null;
  const st = storeState();
  if (checking()) return getCachedBoard(space);
  if (remoteSpace(space)) {
    await refreshRemoteBoard(space);
    return getCachedBoard(space);
  }
  if (st.remotePending?.has(space.id)) return getCachedBoard(space);
  try {
    const reply = await localBridge(space, "get");
    if (st.remotePending?.has(space.id)) return getCachedBoard(space);
    st.remoteRevisions ??= new Map();
    if (st.remoteRevisions.get(space.id) === reply.revision && st.boards.has(space.id)) return st.boards.get(space.id);
    const parsed = reply.board;
    const board = {
      ...defaultBoard(space),
      ...parsed,
      spaceId: space.id,
      spaceName: space.name || parsed.spaceName || "Space",
      pan: {
        x: Number(parsed?.pan?.x) || 0,
        y: Number(parsed?.pan?.y) || 0,
      },
      zoom: clampZoom(parsed?.zoom ?? 1),
      autoFlow: Boolean(parsed?.autoFlow),
      cards: Array.isArray(parsed?.cards) ? parsed.cards : [],
      edges: Array.isArray(parsed?.edges) ? parsed.edges : [],
      frames: Array.isArray(parsed?.frames) ? parsed.frames : [],
    };
    st.remoteRevisions.set(space.id, reply.revision);
    (st.remoteObjectRevisions ??= new WeakMap()).set(board, reply.revision);
    st.boards.set(space.id, board);
    return board;
  } catch (err) {
    st.remoteRevisions?.delete(space.id);
    notify({ title: "Canvas local indisponível", body: String(err?.message ?? err), level: "error" });
    return getCachedBoard(space);
  }
}

export async function saveBoard(board, space) {
  if (!board || checking()) return;
  const st = storeState();
  if (space?.id) {
    const isRemote = Boolean(remoteSpace(space));
    st.remotePending ??= new Map();
    const snapshot = JSON.stringify(board);
    const previous = st.remotePending.get(space.id) ?? Promise.resolve();
    const pending = previous.then(async () => {
      const revision = st.remoteRevisions?.get(space.id);
      if (!revision) throw new Error("Board indisponível. Aguarde a atualização.");
      if (st.boards.get(space.id) !== board || st.remoteObjectRevisions?.get(board) !== revision) {
        throw new Error("O board mudou durante a edição. Recarregue e refaça a alteração.");
      }
      const reply = await commitRemoteBoard(space, revision, snapshot, isRemote ? remoteBridge : localBridge);
      if (reply.error === "conflict") throw new Error("O board foi alterado por outra sessão. Recarregue e refaça a alteração.");
      if (reply.error === "markdown_conflict") throw new Error(`O Markdown de #${reply.card} tem alterações pendentes. Sincronize-o antes de salvar.`);
      if (reply.error || !reply.revision) throw new Error("A gravação não foi confirmada pelo Canvas.");
      st.remoteRevisions.set(space.id, reply.revision);
      st.remoteObjectRevisions.set(board, reply.revision);
      if (!isRemote) {
        const target = boardFilePath(space.id);
        const savedText = await readTextFile(target).catch(() => fs.readFile(target, "utf8").catch(() => null));
        if (savedText !== null) {
          (st.lastSelfBoardText ??= new Map()).set(space.id, savedText);
        }
      }
      bumpCanvasRev();
    });
    st.remotePending.set(space.id, pending);
    try {
      await pending;
    } catch (err) {
      st.remoteRevisions?.delete(space.id);
      notify({ title: isRemote ? "Alteração remota não confirmada" : "Alteração local não confirmada", body: String(err?.message ?? err), level: "error" });
      if (st.remotePending.get(space.id) === pending) {
        st.remotePending.delete(space.id);
        if (isRemote) await refreshRemoteBoard(space);
        else await loadBoard(space);
      }
      throw err;
    } finally {
      if (st.remotePending.get(space.id) === pending) st.remotePending.delete(space.id);
    }
    return;
  }
}

export async function reloadBoardIfExternalChange(space, changedPaths) {
  if (!space?.id || checking()) return false;
  const st = storeState();
  if (st.remotePending?.has(space.id)) return false;
  const target = boardFilePath(space.id);
  const root = boardsDir();
  const relevant = (changedPaths ?? []).some((p) => p === target || p === root);
  if (!relevant) return false;
  const cachedSelfText = st.lastSelfBoardText?.get(space.id);
  if (cachedSelfText !== undefined) {
    const diskText = await readTextFile(target).catch(() => fs.readFile(target, "utf8").catch(() => null));
    if (diskText === cachedSelfText) return false;
    st.lastSelfBoardText.delete(space.id);
  }
  const before = st.remoteRevisions?.get(space.id);
  await loadBoard(space);
  return before !== st.remoteRevisions?.get(space.id);
}

export async function syncCardMarkdown(board, card, space) {
  if (!board || !card || checking()) return null;
  // The bridge writes board and Markdown while holding the same lock as CLI.
  return remoteBoard(board) ? null : cardMarkdownPath(board, card);
}

export async function removeCardMarkdown(board, card) {
  // Removed by the bridge together with the board update.
}

function cardDiffersFromMarkdown(card, parsed) {
  if (parsed.type && parsed.type !== card.type) return true;
  if (parsed.status && parsed.status !== card.status) return true;
  if (parsed.priority && parsed.priority !== card.priority) return true;
  if (typeof parsed.archived === "boolean" && parsed.archived !== Boolean(card.archived)) return true;
  if (parsed.title && parsed.title !== card.title) return true;
  if (parsed.agent && parsed.agent !== card.agent?.terminal) return true;
  if (typeof parsed.body === "string" && parsed.body !== (card.body ?? "")) return true;
  return false;
}

export async function syncExternalMarkdownChanges(board, space, changedPaths) {
  if (!board || !space?.id || checking()) return false;
  const st = storeState();
  const pending = st.remotePending?.get(space.id);
  if (pending) await pending.catch(() => {});
  const now = Date.now();
  const relevant = (changedPaths ?? []).filter((p) => {
    if (!p.endsWith(".md")) return false;
    const selfAt = st.lastSelfWrite.get(p) ?? 0;
    return now - selfAt >= 600 && /\/(C-\d+)\.md$/.test(p);
  });
  if (!relevant.length) return false;

  // Read and diff changed Markdown files in JS first so self-writes never spawn a redundant bridge call.
  const liveBoard = st.boards.get(space.id) ?? board;
  const parsedEdits = [];
  for (const path of relevant) {
    const match = /\/(C-\d+)\.md$/.exec(path);
    if (!match) continue;
    const code = match[1];
    const card = liveBoard.cards.find((c) => c.code === code);
    if (!card) continue;
    try {
      const text = await readTextFile(path).catch(() => fs.readFile(path, "utf8"));
      if (text === null) continue;
      const parsed = parseCardMarkdown(text);
      if (parsed && cardDiffersFromMarkdown(card, parsed)) {
        parsedEdits.push({ code, parsed });
      }
    } catch {
      // Ignore transient read errors during external writes.
    }
  }
  if (!parsedEdits.length) return false;

  // Reload latest board JSON from disk first so CLI writes (edges/loops/positions) are never overwritten.
  const latest = (await loadBoard(space)) ?? liveBoard;
  let updated = false;
  for (const { code, parsed } of parsedEdits) {
    const card = latest.cards.find((c) => c.code === code);
    if (!card) continue;
    let changed = false;
    if (parsed.type && parsed.type !== card.type) { card.type = parsed.type; changed = true; }
    if (parsed.status && parsed.status !== card.status) { card.status = parsed.status; changed = true; }
    if (parsed.priority && parsed.priority !== card.priority) { card.priority = parsed.priority; changed = true; }
    if (typeof parsed.archived === "boolean" && parsed.archived !== Boolean(card.archived)) {
      card.archived = parsed.archived;
      card.archivedAt = parsed.archived ? new Date().toISOString() : null;
      changed = true;
    }
    if (parsed.title && parsed.title !== card.title) { card.title = parsed.title; changed = true; }
    if (parsed.agent && parsed.agent !== card.agent?.terminal) { card.agent = makeCardAgent(parsed.agent); changed = true; }
    if (typeof parsed.body === "string" && parsed.body !== (card.body ?? "")) { card.body = parsed.body; changed = true; }
    if (changed) {
      card.updatedAt = new Date().toISOString();
      updated = true;
    }
  }
  if (updated) {
    await saveBoard(latest, space);
  }
  return updated;
}

export function nextCardCode(board) {
  const num = Math.max(1, Number(board.nextNum) || 1);
  board.nextNum = num + 1;
  return `C-${String(num).padStart(2, "0")}`;
}

export function maxZ(board) {
  let z = 0;
  for (const c of board.cards) {
    if ((c.z ?? 0) > z) z = c.z;
  }
  return z;
}

function rectOverlaps(ax, ay, aw, ah, bx, by, bw, bh, pad = 24) {
  return !(ax + aw + pad <= bx || bx + bw + pad <= ax || ay + ah + pad <= by || by + bh + pad <= ay);
}

export function findFreeSpot(board, viewportWidth = 360, newHeight = 168) {
  const cz = clampZoom(board?.zoom ?? 1);
  const worldViewportW = Math.max(CARD_WIDTH + 40, viewportWidth / cz);
  const stepX = CARD_WIDTH + CARD_GAP_X;
  const cols = Math.max(1, Math.floor((worldViewportW - 24) / stepX));
  const ox = snapGrid((-board.pan.x / cz) + 16);
  const oy = snapGrid((-board.pan.y / cz) + 16);
  const collides = (x, y) =>
    board.cards
      .filter((c) => !c.archived)
      .some((c) =>
        rectOverlaps(x, y, CARD_WIDTH, newHeight, c.x, c.y, CARD_WIDTH, estimateCardHeight(c), 24),
      );
  for (let row = 0; row < 50; row++) {
    for (let col = 0; col < cols; col++) {
      const x = snapGrid(ox + col * stepX);
      const y = snapGrid(oy + row * 180);
      if (!collides(x, y)) return { x, y };
    }
  }
  return { x: ox + 24, y: oy + 24 };
}

function buildCard(board, fields, spot) {
  const now = new Date().toISOString();
  return {
    id: `card_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    code: nextCardCode(board),
    type: CARD_TYPES.some((t) => t.key === fields.type) ? fields.type : "idea",
    status: CARD_STATUSES.some((s) => s.key === fields.status) ? fields.status : "todo",
    priority: CARD_PRIORITIES.some((p) => p.key === fields.priority) ? fields.priority : "med",
    title: String(fields.title ?? "").trim() || "Novo card",
    body: String(fields.body ?? "").trimEnd(),
    images: Array.isArray(fields.images) ? fields.images : [],
    archived: Boolean(fields.archived),
    x: spot.x,
    y: spot.y,
    z: maxZ(board) + 1,
    createdAt: now,
    updatedAt: now,
  };
}

function newEdgeId() {
  return `edge_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

function buildLoopEdge(board, fromId, toId, options = {}) {
  return {
    id: newEdgeId(),
    from: fromId,
    to: toId,
    kind: "loop",
    loopId: options.loopId || nextLoopCode(board),
    until: String(options.until ?? "").trim(),
    iteration: Math.max(1, Number(options.iteration) || 1),
    maxIterations: Math.max(1, Number(options.maxIterations) || DEFAULT_LOOP_MAX),
    passed: false,
    history: [],
  };
}

// First spot, from the top of the visible viewport, where a whole block overlaps no active card.
function findFreeBlock(board, viewportWidth, width, height) {
  const cz = clampZoom(board.zoom ?? 1);
  const ox = snapGrid(-board.pan.x / cz + 16);
  const oy = snapGrid(-board.pan.y / cz + 16);
  const maxX = ox + Math.max(0, viewportWidth / cz - width - 32);
  const taken = board.cards
    .filter((c) => !c.archived)
    .map((c) => ({ x: c.x, y: c.y, h: estimateCardHeight(c) }));
  const isFree = (x, y) =>
    !taken.some((c) => rectOverlaps(x, y, width, height, c.x, c.y, CARD_WIDTH, c.h, 32));
  const bottom = taken.reduce((max, c) => Math.max(max, c.y + c.h), oy);
  for (let y = oy; y <= bottom; y += 40) {
    for (let x = ox; x <= maxX; x += CARD_WIDTH + CARD_GAP_X) {
      const spot = { x: snapGrid(x), y: snapGrid(y) };
      if (isFree(spot.x, spot.y)) return spot;
    }
  }
  // Below everything (or the viewport top on an empty board).
  return { x: ox, y: taken.length ? snapGrid(bottom + COMPONENT_GAP_Y) : oy };
}

// Creates every card and edge of a template as a single undo step.
export async function createFlowTemplate(space, templateId, viewportWidth = 360) {
  const board = getCachedBoard(space);
  const template = FLOW_TEMPLATES.find((item) => item.id === templateId);
  if (!board || !template) return null;

  const heights = template.cards.map((spec) => estimateCardHeight(spec));
  const columns = [];
  template.cards.forEach((spec, i) => (columns[spec.col] ??= []).push(i));
  const columnHeights = columns.map(
    (list) => list.reduce((sum, i) => sum + heights[i], 0) + FLOW_GAP_Y * (list.length - 1),
  );
  const tallest = Math.max(...columnHeights);
  const headroom = template.loop ? LOOP_HEADROOM : 0;
  const blockWidth = columns.length * CARD_WIDTH + (columns.length - 1) * FLOW_GAP_X;
  const origin = findFreeBlock(board, viewportWidth, blockWidth, headroom + tallest);

  // Shorter columns are centered against the tallest one.
  const spots = [];
  columns.forEach((list, col) => {
    let y = origin.y + headroom + (tallest - columnHeights[col]) / 2;
    for (const i of list) {
      spots[i] = { x: snapGrid(origin.x + col * (CARD_WIDTH + FLOW_GAP_X)), y: snapGrid(y) };
      y += heights[i] + FLOW_GAP_Y;
    }
  });

  pushBoardHistory(board);
  const cards = template.cards.map((spec, i) => {
    const card = buildCard(board, spec, spots[i]);
    board.cards.push(card);
    return card;
  });
  const edges = template.deps.map(([from, to]) => ({ id: newEdgeId(), from: cards[from].id, to: cards[to].id }));
  if (template.loop) {
    const { gate, entry, ...options } = template.loop;
    edges.push(buildLoopEdge(board, cards[gate].id, cards[entry].id, options));
  }
  boardEdges(board).push(...edges);
  wakeStoreListeners();
  await Promise.all([saveBoard(board, space), ...cards.map((card) => syncCardMarkdown(board, card, space))]);
  return { cards, edges };
}

export async function createCard(space, fields, viewportWidth = 360) {
  const board = getCachedBoard(space);
  if (!board) return null;
  pushBoardHistory(board);
  const estHeight = estimateCardHeight({ title: fields.title, body: fields.body });
  const spot =
    typeof fields.x === "number" && typeof fields.y === "number"
      ? {
          x: snapGrid(fields.x),
          y: snapGrid(fields.y),
        }
      : findFreeSpot(board, viewportWidth, estHeight);
  const card = buildCard(board, fields, spot);
  board.cards.push(card);
  wakeStoreListeners();
  await Promise.all([saveBoard(board, space), syncCardMarkdown(board, card, space)]);
  return card;
}

export async function updateCard(space, cardId, patch, options = {}) {
  const board = getCachedBoard(space);
  const card = board?.cards.find((c) => c.id === cardId);
  if (!board || !card) return null;
  if (options?.recordHistory !== false) pushBoardHistory(board);
  Object.assign(card, patch, { updatedAt: new Date().toISOString() });
  wakeStoreListeners();
  await Promise.all([saveBoard(board, space), syncCardMarkdown(board, card, space)]);
  return card;
}

function makeCardAgent(terminal, label = "") {
  return { terminal, label: label || terminal, assignedAt: new Date().toISOString() };
}

export async function assignCardAgent(space, cardId, terminal, label = "", options = {}) {
  let address = String(terminal ?? "").trim();
  if (space?.machine && address.startsWith(`${space.machine}/`)) address = address.slice(space.machine.length + 1);
  const card = getCachedBoard(space)?.cards.find((c) => c.id === cardId);
  if (!address || !card) return null;
  const agent = makeCardAgent(address, label);
  if (card.agent?.terminal === address && card.agent.label === agent.label) return card;
  return updateCard(space, cardId, { agent }, options);
}

export async function unassignCardAgent(space, cardId, options = {}) {
  const card = getCachedBoard(space)?.cards.find((c) => c.id === cardId);
  if (!card?.agent) return card ?? null;
  return updateCard(space, cardId, { agent: null }, options);
}

function shortAgentLabel(program, name, address) {
  return `${program?.key || program?.name || name || ""} ${address}`.trim();
}

// Live terminals by address; an agent's own report wins over the raw terminal entry.
export function buildLiveAgentMap() {
  const map = new Map();
  if (checking()) return map;
  const withPane = new Set(panes().map((p) => p.terminal).filter(Boolean));
  const add = (item, status) => {
    map.set(item.address, {
      status,
      label: shortAgentLabel(item.program, item.name, item.address),
      live: true,
      hasPane: withPane.has(item.address),
    });
  };
  for (const term of terminals()) {
    if (term.state !== "live") continue;
    const status = typeof term.status === "string" ? term.status : term.status?.state;
    add(term, status === "error" ? "blocked" : status || "idle");
  }
  for (const agent of agents()) add(agent, agent.status);
  return map;
}

// Sub-agents without a pane can only be peeked. Leaves fullscreen first so the terminal shows.
export function focusAgentTerminal(address, hasPane) {
  if (isDetachedWindow()) {
    focusAgentInMainWindow(getPrimaryAppHome(), address, hasPane);
    return;
  }
  const overlayId = getFullscreenOverlayId();
  if (overlayId) {
    setFullscreenOverlayId(null);
    closeOverlay(overlayId);
  }
  run(hasPane ? "pane.focus" : "terminal.peek", { terminal: address });
}

// A card belongs to at most one frame; frames left without cards are dropped.
function releaseCardsFromFrames(board, cardIds, keepFrameId = null) {
  board.frames = boardFrames(board).filter((frame) => {
    if (frame.id === keepFrameId) return true;
    frame.cardIds = (frame.cardIds ?? []).filter((id) => !cardIds.has(id));
    return frame.cardIds.length > 0;
  });
}

function existingCardIds(board, cardIds) {
  const known = new Set(board.cards.map((c) => c.id));
  return [...new Set(cardIds ?? [])].filter((id) => known.has(id));
}

export async function createFrame(space, cardIds, title = "", colorKey = "") {
  const board = getCachedBoard(space);
  const ids = board ? existingCardIds(board, cardIds) : [];
  if (!ids.length) return null;
  pushBoardHistory(board);
  releaseCardsFromFrames(board, new Set(ids));

  const frames = boardFrames(board);
  const titles = new Set(frames.map((f) => f.title));
  let num = frames.length + 1;
  while (titles.has(`Grupo ${num}`)) num += 1;
  const frame = {
    id: `frame_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    title: String(title).trim() || `Grupo ${num}`,
    colorKey: colorKey || FRAME_COLORS[frames.length % FRAME_COLORS.length].key,
    cardIds: ids,
  };
  frames.push(frame);
  wakeStoreListeners();
  await saveBoard(board, space);
  return frame;
}

export async function updateFrame(space, frameId, patch) {
  const board = getCachedBoard(space);
  const frame = boardFrames(board).find((f) => f.id === frameId);
  if (!frame) return null;
  const next = {
    title: String(patch.title ?? "").trim() || frame.title,
    colorKey: FRAME_COLORS.some((c) => c.key === patch.colorKey) ? patch.colorKey : frame.colorKey,
    cardIds: patch.cardIds ? existingCardIds(board, patch.cardIds) : (frame.cardIds ?? []),
  };
  const unchanged =
    next.title === frame.title &&
    next.colorKey === frame.colorKey &&
    JSON.stringify(next.cardIds) === JSON.stringify(frame.cardIds);
  if (unchanged) return frame;
  pushBoardHistory(board);
  releaseCardsFromFrames(board, new Set(next.cardIds), frame.id);
  Object.assign(frame, next);
  if (!frame.cardIds.length) board.frames = boardFrames(board).filter((f) => f !== frame);
  wakeStoreListeners();
  await saveBoard(board, space);
  return frame;
}

// Removes only the grouping; its cards stay on the board.
export async function deleteFrame(space, frameId) {
  const board = getCachedBoard(space);
  if (!boardFrames(board).some((f) => f.id === frameId)) return false;
  pushBoardHistory(board);
  board.frames = boardFrames(board).filter((f) => f.id !== frameId);
  wakeStoreListeners();
  await saveBoard(board, space);
  return true;
}

export async function deleteCard(space, cardId) {
  return (await deleteCards(space, [cardId])) > 0;
}

export async function deleteCards(space, cardIds) {
  const board = getCachedBoard(space);
  const idSet = new Set((cardIds ?? []).filter(Boolean));
  if (!board || !idSet.size) return 0;
  const removed = [];
  const kept = [];
  for (const c of board.cards) {
    if (idSet.has(c.id)) removed.push(c);
    else kept.push(c);
  }
  if (!removed.length) return 0;
  pushBoardHistory(board);
  board.cards = kept;
  releaseCardsFromFrames(board, idSet);
  const edges = boardEdges(board);
  const touchedIds = new Set();
  board.edges = edges.filter((e) => {
    const hitFrom = idSet.has(e.from);
    const hitTo = idSet.has(e.to);
    if (hitFrom || hitTo) {
      if (!hitFrom) touchedIds.add(e.from);
      if (!hitTo) touchedIds.add(e.to);
      return false;
    }
    return true;
  });
  wakeStoreListeners();
  const touchedCards = board.cards.filter((c) => touchedIds.has(c.id));
  const keepPaths = new Set();
  for (const c of board.cards) {
    for (const im of c.images ?? []) {
      if (im?.absPath) keepPaths.add(im.absPath);
      if (im?.previewPath) keepPaths.add(im.previewPath);
    }
  }
  const removedImages = removed.flatMap((c) => c.images ?? []);
  await saveBoard(board, space);
  await Promise.all([
    removeImageFiles(removedImages, keepPaths, board),
    ...removed.map((c) => removeCardMarkdown(board, c)),
    ...touchedCards.map((c) => syncCardMarkdown(board, c, space)),
  ]);
  return removed.length;
}

export async function archiveCards(space, cardIds, archived = true) {
  const board = getCachedBoard(space);
  const idSet = new Set((cardIds ?? []).filter(Boolean));
  if (!board || !idSet.size) return 0;
  const now = new Date().toISOString();
  const changed = [];
  for (const c of board.cards) {
    if (!idSet.has(c.id)) continue;
    if (Boolean(c.archived) === Boolean(archived)) continue;
    changed.push(c);
  }
  if (!changed.length) return 0;
  pushBoardHistory(board);
  for (const c of changed) {
    c.archived = Boolean(archived);
    c.archivedAt = c.archived ? now : null;
    c.updatedAt = now;
  }
  wakeStoreListeners();
  await Promise.all([
    saveBoard(board, space),
    ...changed.map((c) => syncCardMarkdown(board, c, space)),
  ]);
  return changed.length;
}

export async function connectCards(space, fromId, toId, options = {}) {
  const board = getCachedBoard(space);
  if (!board || !fromId || !toId || fromId === toId) return null;
  const fromCard = board.cards.find((c) => c.id === fromId);
  const toCard = board.cards.find((c) => c.id === toId);
  if (!fromCard || !toCard) return null;
  const edges = boardEdges(board);
  const existing = edges.find((e) => e.from === fromId && e.to === toId);
  if (existing) return existing;

  pushBoardHistory(board);
  const isLoop = options.kind === "loop" || (options.kind !== "dep" && hasDepPath(board, toId, fromId));
  const edge = isLoop
    ? buildLoopEdge(board, fromId, toId, options)
    : { id: newEdgeId(), from: fromId, to: toId };
  edges.push(edge);
  wakeStoreListeners();
  const touched = isLoop ? computeLoopNodes(board, edge) : [fromCard, toCard];
  await Promise.all([
    saveBoard(board, space),
    ...touched.map((c) => syncCardMarkdown(board, c, space)),
  ]);
  return edge;
}

export async function updateLoopEdge(space, edgeId, patch) {
  const board = getCachedBoard(space);
  const edge = board ? boardEdges(board).find((e) => e.id === edgeId) : null;
  if (!board || !edge || !isLoopEdge(edge)) return null;
  pushBoardHistory(board);
  if (patch.until !== undefined) edge.until = String(patch.until ?? "").trim();
  if (patch.maxIterations !== undefined) {
    edge.maxIterations = Math.max(1, Number(patch.maxIterations) || DEFAULT_LOOP_MAX);
  }
  if (patch.iteration !== undefined) {
    edge.iteration = Math.max(1, Number(patch.iteration) || 1);
  }
  if (patch.passed !== undefined) {
    edge.passed = Boolean(patch.passed);
  }
  wakeStoreListeners();
  const touched = computeLoopNodes(board, edge);
  await Promise.all([
    saveBoard(board, space),
    ...touched.map((c) => syncCardMarkdown(board, c, space)),
  ]);
  return edge;
}

export async function retryLoop(space, edgeId, reason = "", options = {}) {
  const board = getCachedBoard(space);
  const edge = board ? boardEdges(board).find((e) => e.id === edgeId) : null;
  if (!board || !edge || !isLoopEdge(edge)) return null;
  pushBoardHistory(board);
  const prevIter = Math.max(1, Number(edge.iteration) || 1);
  const maxIterations = Math.max(1, Number(edge.maxIterations) || DEFAULT_LOOP_MAX);
  const nextIter = prevIter + 1;
  const now = new Date().toISOString();
  edge.iteration = nextIter;
  edge.passed = false;

  const cycleCards = computeLoopNodes(board, edge);
  const gateCard = board.cards.find((c) => c.id === edge.from) ?? null;
  const onlyGate = Boolean(options?.onlyGate);
  const explicitIds = options?.reopenIds ? new Set(options.reopenIds) : null;
  let reopenCards;
  let selective = false;
  if (onlyGate && gateCard) {
    reopenCards = [gateCard];
    selective = true;
  } else if (explicitIds && explicitIds.size > 0) {
    if (gateCard) explicitIds.add(gateCard.id);
    reopenCards = board.cards.filter((c) => explicitIds.has(c.id));
    selective = reopenCards.length !== cycleCards.length || reopenCards.some((c) => !cycleCards.includes(c));
  } else {
    reopenCards = cycleCards;
  }

  if (!Array.isArray(edge.history)) edge.history = [];
  const histEntry = {
    iteration: prevIter,
    nextIteration: nextIter,
    at: now,
    reason: String(reason ?? "").trim(),
  };
  if (selective) {
    histEntry.reopened = reopenCards.map((c) => c.code);
  }
  edge.history.push(histEntry);

  for (const c of reopenCards) {
    c.status = "todo";
    c.updatedAt = now;
  }
  const toSync = new Map();
  for (const c of cycleCards) toSync.set(c.id, c);
  for (const c of reopenCards) toSync.set(c.id, c);
  wakeStoreListeners();
  await Promise.all([
    saveBoard(board, space),
    ...[...toSync.values()].map((c) => syncCardMarkdown(board, c, space)),
  ]);
  return {
    iteration: nextIter,
    maxIterations,
    reachedLimit: nextIter >= maxIterations,
    reopened: reopenCards.map((c) => c.code),
  };
}

export async function passLoop(space, edgeId) {
  const board = getCachedBoard(space);
  const edge = board ? boardEdges(board).find((e) => e.id === edgeId) : null;
  if (!board || !edge || !isLoopEdge(edge)) return null;
  pushBoardHistory(board);
  const now = new Date().toISOString();
  edge.passed = true;
  const gateCard = board.cards.find((c) => c.id === edge.from);
  if (gateCard) {
    gateCard.status = "done";
    gateCard.updatedAt = now;
  }
  const cycleCards = computeLoopNodes(board, edge);
  wakeStoreListeners();
  await Promise.all([
    saveBoard(board, space),
    ...cycleCards.map((c) => syncCardMarkdown(board, c, space)),
  ]);
  return edge;
}

export async function disconnectEdge(space, edgeId) {
  const board = getCachedBoard(space);
  if (!board) return false;
  const edges = boardEdges(board);
  const idx = edges.findIndex((e) => e.id === edgeId);
  if (idx < 0) return false;
  pushBoardHistory(board);
  const removed = edges[idx];
  const touched = isLoopEdge(removed)
    ? computeLoopNodes(board, removed)
    : [
        board.cards.find((c) => c.id === removed.from),
        board.cards.find((c) => c.id === removed.to),
      ].filter(Boolean);
  edges.splice(idx, 1);
  wakeStoreListeners();
  await Promise.all([
    saveBoard(board, space),
    ...touched.map((c) => syncCardMarkdown(board, c, space)),
  ]);
  return true;
}

export async function clearCardEdges(space, cardId) {
  const board = getCachedBoard(space);
  if (!board) return 0;
  const edges = boardEdges(board);
  const touchedIds = new Set([cardId]);
  const kept = [];
  let removedCount = 0;
  for (const e of edges) {
    if (e.from === cardId || e.to === cardId) {
      touchedIds.add(e.from);
      touchedIds.add(e.to);
      removedCount += 1;
    } else {
      kept.push(e);
    }
  }
  if (!removedCount) return 0;
  pushBoardHistory(board);
  board.edges = kept;
  wakeStoreListeners();
  const touchedCards = board.cards.filter((c) => touchedIds.has(c.id));
  await Promise.all([
    saveBoard(board, space),
    ...touchedCards.map((c) => syncCardMarkdown(board, c, space)),
  ]);
  return removedCount;
}

export async function duplicateCard(space, cardId) {
  const board = getCachedBoard(space);
  const orig = board?.cards.find((c) => c.id === cardId);
  if (!board || !orig) return null;
  return createCard(space, {
    type: orig.type,
    status: "todo",
    priority: orig.priority,
    title: `${orig.title} (cópia)`,
    body: orig.body,
    x: orig.x + 24,
    y: orig.y + 24,
  });
}

function wrapLineCount(text, maxChars) {
  let lines = 0;
  for (const rawLine of text.split("\n")) {
    const words = rawLine.trim().split(/\s+/).filter(Boolean);
    if (!words.length) {
      lines += 1;
      continue;
    }
    let cur = 0;
    let count = 1;
    for (const w of words) {
      if (cur === 0) {
        if (w.length > maxChars) {
          count += Math.ceil(w.length / maxChars) - 1;
          cur = w.length % maxChars || maxChars;
        } else {
          cur = w.length;
        }
      } else if (cur + 1 + w.length <= maxChars) {
        cur += 1 + w.length;
      } else {
        count += 1;
        if (w.length > maxChars) {
          count += Math.ceil(w.length / maxChars) - 1;
          cur = w.length % maxChars || maxChars;
        } else {
          cur = w.length;
        }
      }
    }
    lines += count;
  }
  return lines;
}

export function cleanBodyPreview(bodyText, maxChars = 115) {
  const cleaned = String(bodyText ?? "")
    .replace(/^\s*[-*]\s+\[[ xX]\]\s*/gm, "• ")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .trim();
  if (!cleaned) return "";
  return cleaned.length > maxChars ? cleaned.slice(0, maxChars).trimEnd() + "…" : cleaned;
}

export function estimateCardHeight(card) {
  const title = (card?.title ?? "").trim();
  const preview = cleanBodyPreview(card?.body ?? "", 115);
  const titleLines = Math.min(5, Math.max(1, wrapLineCount(title || "Card", 25)));
  const bodyLines = preview ? Math.min(6, wrapLineCount(preview, 30)) : 0;
  const agentH = card?.agent?.terminal ? AGENT_ROW_HEIGHT : 0;
  return 88 + titleLines * 20 + (bodyLines ? bodyLines * 17 + 8 : 0) + agentH;
}

function layoutSugiyamaUnits(units, unitEdges, startX, startY, gapX, gapY) {
  if (!units.length) return { positions: new Map(), maxX: startX, maxY: startY, columns: 0 };
  const idSet = new Set(units.map((u) => u.id));
  const outAdj = new Map(units.map((u) => [u.id, []]));
  const inAdj = new Map(units.map((u) => [u.id, []]));
  for (const e of unitEdges) {
    if (!idSet.has(e.from) || !idSet.has(e.to) || e.from === e.to) continue;
    if (!outAdj.get(e.from).includes(e.to)) outAdj.get(e.from).push(e.to);
    if (!inAdj.get(e.to).includes(e.from)) inAdj.get(e.to).push(e.from);
  }

  // 1. Topological longest-path layering with graceful cycle breaking.
  const indeg = new Map(units.map((u) => [u.id, inAdj.get(u.id).length]));
  const layer = new Map();
  const visited = new Set();
  const cmpRoot = (a, b) =>
    (outAdj.get(b.id).length - outAdj.get(a.id).length) || a.code.localeCompare(b.code);

  const queue = [];
  for (const u of [...units].sort(cmpRoot)) {
    if (indeg.get(u.id) === 0) {
      layer.set(u.id, 0);
      queue.push(u.id);
    }
  }

  while (visited.size < units.length) {
    if (!queue.length) {
      const rem = units
        .filter((u) => !visited.has(u.id))
        .sort((a, b) => (indeg.get(a.id) - indeg.get(b.id)) || cmpRoot(a, b));
      const pick = rem[0];
      const knownParentLayers = inAdj
        .get(pick.id)
        .filter((pid) => layer.has(pid))
        .map((pid) => layer.get(pid));
      layer.set(pick.id, knownParentLayers.length ? Math.max(...knownParentLayers) + 1 : 0);
      queue.push(pick.id);
    }
    while (queue.length) {
      const u = queue.shift();
      if (visited.has(u)) continue;
      visited.add(u);
      const lu = layer.get(u) ?? 0;
      for (const v of outAdj.get(u)) {
        if (visited.has(v)) continue;
        layer.set(v, Math.max(layer.get(v) ?? 0, lu + 1));
        const nextDeg = Math.max(0, (indeg.get(v) ?? 1) - 1);
        indeg.set(v, nextDeg);
        if (nextDeg === 0) queue.push(v);
      }
    }
  }

  // Pull pure source nodes right so feeders sit right beside their earliest downstream target.
  for (const u of units) {
    if (inAdj.get(u.id).length === 0 && outAdj.get(u.id).length > 0) {
      const minChildLayer = Math.min(...outAdj.get(u.id).map((vid) => layer.get(vid) ?? 0));
      if (minChildLayer > 1) {
        layer.set(u.id, minChildLayer - 1);
      }
    }
  }

  const minLayer = Math.min(...units.map((u) => layer.get(u.id) ?? 0));
  let maxLayer = 0;
  for (const u of units) {
    const l = (layer.get(u.id) ?? 0) - minLayer;
    layer.set(u.id, l);
    if (l > maxLayer) maxLayer = l;
  }

  // 2. Expand long edges (span > 1 layer) with virtual corridor nodes so units never cover passing arrows.
  const CORRIDOR_HEIGHT = 44;
  const nodesById = new Map();
  const vOut = new Map();
  const vIn = new Map();
  for (const u of units) {
    nodesById.set(u.id, { id: u.id, code: u.code, unit: u, isDummy: false, w: u.w, h: u.h });
    vOut.set(u.id, []);
    vIn.set(u.id, []);
  }
  const addVEdge = (u, v) => {
    if (!vOut.get(u).includes(v)) vOut.get(u).push(v);
    if (!vIn.get(v).includes(u)) vIn.get(v).push(u);
  };

  let dummySeq = 0;
  for (const u of units) {
    const lu = layer.get(u.id);
    for (const vid of outAdj.get(u.id)) {
      const lv = layer.get(vid);
      if (lv <= lu) continue;
      if (lv - lu === 1) {
        addVEdge(u.id, vid);
      } else {
        let prev = u.id;
        for (let ml = lu + 1; ml < lv; ml++) {
          const did = `__dummy_${++dummySeq}`;
          nodesById.set(did, { id: did, code: `${u.code}~${ml}`, unit: null, isDummy: true, w: 0, h: CORRIDOR_HEIGHT });
          layer.set(did, ml);
          vOut.set(did, []);
          vIn.set(did, []);
          addVEdge(prev, did);
          prev = did;
        }
        addVEdge(prev, vid);
      }
    }
  }

  // 3. Group into layers and minimize crossings via Sugiyama barycenter sweeps.
  const layers = Array.from({ length: maxLayer + 1 }, () => []);
  for (const node of nodesById.values()) {
    layers[layer.get(node.id)].push(node);
  }
  layers[0].sort((a, b) =>
    (vOut.get(b.id).length - vOut.get(a.id).length) || a.code.localeCompare(b.code),
  );
  for (let l = 1; l <= maxLayer; l++) {
    layers[l].sort((a, b) => a.code.localeCompare(b.code));
  }

  const orderMap = () => {
    const m = new Map();
    for (let l = 0; l <= maxLayer; l++) {
      layers[l].forEach((n, idx) => m.set(n.id, idx));
    }
    return m;
  };

  for (let pass = 0; pass < 4; pass++) {
    for (let l = 1; l <= maxLayer; l++) {
      const pos = orderMap();
      const score = new Map();
      layers[l].forEach((n) => {
        const preds = vIn.get(n.id).filter((pid) => (layer.get(pid) ?? 0) < l);
        if (preds.length) {
          score.set(n.id, preds.reduce((sum, pid) => sum + (pos.get(pid) ?? 0), 0) / preds.length);
        } else {
          score.set(n.id, -1);
        }
      });
      layers[l].sort((a, b) => (score.get(a.id) - score.get(b.id)) || a.code.localeCompare(b.code));
    }
    for (let l = maxLayer - 1; l >= 0; l--) {
      const pos = orderMap();
      const score = new Map();
      layers[l].forEach((n, idx) => {
        const preds = vIn.get(n.id).filter((pid) => (layer.get(pid) ?? 0) < l);
        const succs = vOut.get(n.id).filter((vid) => (layer.get(vid) ?? 0) > l);
        if (l > 0 && preds.length === 0) {
          const targetIdx = succs.length
            ? succs.reduce((sum, vid) => sum + (pos.get(vid) ?? 0), 0) / succs.length
            : 0;
          const mid = (layers[l + 1].length - 1) / 2;
          score.set(n.id, targetIdx <= mid ? -1 : layers[l].length + 1);
        } else if (succs.length) {
          score.set(n.id, succs.reduce((sum, vid) => sum + (pos.get(vid) ?? 0), 0) / succs.length);
        } else {
          score.set(n.id, idx);
        }
      });
      layers[l].sort((a, b) => (score.get(a.id) - score.get(b.id)) || a.code.localeCompare(b.code));
    }
  }

  // 4. Assign Y positions aligned to parent/child barycenters with corridor reservation & zero overlap.
  const posY = new Map();
  const centerOf = (id) => (posY.get(id) ?? 0) + (nodesById.get(id)?.h ?? 0) / 2;

  const packLayer = (list, desiredCenters) => {
    const firstAnchored = list.findIndex((n) => desiredCenters.has(n.id));
    if (firstAnchored > 0) {
      const anchor = list[firstAnchored];
      let topCursor = desiredCenters.get(anchor.id) - anchor.h / 2;
      for (let i = firstAnchored - 1; i >= 0; i--) {
        const n = list[i];
        const y = topCursor - gapY - n.h;
        posY.set(n.id, y);
        topCursor = y;
      }
    }

    let cursor = firstAnchored > 0
      ? posY.get(list[firstAnchored - 1].id) + list[firstAnchored - 1].h + gapY
      : 0;
    let hasPlaced = firstAnchored > 0;
    const startIdx = firstAnchored > 0 ? firstAnchored : 0;

    for (let i = startIdx; i < list.length; i++) {
      const n = list[i];
      const desired = desiredCenters.get(n.id);
      let y;
      if (desired !== undefined) {
        y = desired - n.h / 2;
        if (hasPlaced && y < cursor) y = cursor;
      } else {
        y = hasPlaced ? cursor : 0;
      }
      posY.set(n.id, y);
      cursor = y + n.h + gapY;
      hasPlaced = true;
    }
  };

  for (let l = 0; l <= maxLayer; l++) {
    const desired = new Map();
    if (l > 0) {
      for (const n of layers[l]) {
        const preds = vIn.get(n.id).filter((pid) => (layer.get(pid) ?? 0) < l && posY.has(pid));
        if (preds.length) {
          desired.set(n.id, preds.reduce((sum, pid) => sum + centerOf(pid), 0) / preds.length);
        }
      }
    }
    packLayer(layers[l], desired);
  }

  for (let l = maxLayer - 1; l >= 0; l--) {
    const desired = new Map();
    for (const n of layers[l]) {
      const preds = vIn.get(n.id).filter((pid) => (layer.get(pid) ?? 0) < l && posY.has(pid));
      const succs = vOut.get(n.id).filter((vid) => (layer.get(vid) ?? 0) > l && posY.has(vid));
      if (l > 0 && preds.length === 0) continue;
      if (preds.length && succs.length) {
        const pAvg = preds.reduce((sum, pid) => sum + centerOf(pid), 0) / preds.length;
        const sAvg = succs.reduce((sum, vid) => sum + centerOf(vid), 0) / succs.length;
        desired.set(n.id, (pAvg + sAvg) / 2);
      } else if (succs.length) {
        desired.set(n.id, succs.reduce((sum, vid) => sum + centerOf(vid), 0) / succs.length);
      } else if (posY.has(n.id)) {
        desired.set(n.id, centerOf(n.id));
      }
    }
    packLayer(layers[l], desired);
  }

  for (let l = 1; l <= maxLayer; l++) {
    const desired = new Map();
    for (const n of layers[l]) {
      const preds = vIn.get(n.id).filter((pid) => (layer.get(pid) ?? 0) < l && posY.has(pid));
      const succs = vOut.get(n.id).filter((vid) => (layer.get(vid) ?? 0) > l && posY.has(vid));
      if (preds.length === 0) continue;
      const pAvg = preds.reduce((sum, pid) => sum + centerOf(pid), 0) / preds.length;
      if (succs.length) {
        const sAvg = succs.reduce((sum, vid) => sum + centerOf(vid), 0) / succs.length;
        desired.set(n.id, (pAvg + sAvg) / 2);
      } else {
        desired.set(n.id, pAvg);
      }
    }
    packLayer(layers[l], desired);
  }

  // Normalize vertical origin to startY using real units and compute variable-width layer X offsets.
  let minY = Infinity;
  for (const u of units) {
    const y = posY.get(u.id) ?? 0;
    if (y < minY) minY = y;
  }
  if (!Number.isFinite(minY)) minY = 0;

  const positions = new Map();
  let curX = snapGrid(startX);
  let maxX = curX;
  let maxBottom = startY;
  for (let l = 0; l <= maxLayer; l++) {
    const layerW = layers[l].reduce((m, n) => (n.isDummy ? m : Math.max(m, n.w)), 0);
    let prevBottom = -Infinity;
    for (const n of layers[l]) {
      let y = snapGrid(startY + ((posY.get(n.id) ?? 0) - minY));
      if (prevBottom !== -Infinity && y < prevBottom + gapY) {
        y = snapGrid(prevBottom + gapY);
      }
      prevBottom = y + n.h;
      if (!n.isDummy && n.unit) {
        positions.set(n.unit.id, { x: curX, y });
        if (curX + n.w > maxX) maxX = curX + n.w;
        if (prevBottom > maxBottom) maxBottom = prevBottom;
      }
    }
    curX = snapGrid(curX + layerW + gapX);
  }

  return { positions, maxX, maxY: maxBottom, columns: maxLayer + 1 };
}

function layoutFlatCards(compCards, compEdges, heightOf, startX, startY) {
  const units = compCards.map((c) => ({ id: c.id, code: c.code, w: CARD_WIDTH, h: heightOf(c) }));
  const res = layoutSugiyamaUnits(units, compEdges, startX, startY, FLOW_GAP_X, FLOW_GAP_Y);
  for (const c of compCards) {
    const pos = res.positions.get(c.id);
    if (pos) {
      c.x = pos.x;
      c.y = pos.y;
    }
  }
  return { maxY: res.maxY, columns: res.columns };
}

function computeFrameTopPad(memberCards, internalLoops, localPos) {
  let padTop = snapGrid(FRAME_PAD_TOP);
  if (!internalLoops.length || !memberCards.length) return padTop;
  let minCardY = Infinity;
  for (const c of memberCards) {
    const p = localPos.get(c.id);
    if (p && p.y < minCardY) minCardY = p.y;
  }
  if (!Number.isFinite(minCardY)) return padTop;
  for (const e of internalLoops) {
    const pFrom = localPos.get(e.from);
    const pTo = localPos.get(e.to);
    if (!pFrom || !pTo) continue;
    const minX = Math.min(pFrom.x, pTo.x);
    const maxX = Math.max(pFrom.x, pTo.x);
    let cycleTop = Math.min(pFrom.y, pTo.y);
    for (const c of memberCards) {
      const p = localPos.get(c.id);
      if (p && p.x >= minX && p.x <= maxX && p.y < cycleTop) cycleTop = p.y;
    }
    const spanX = Math.abs(pTo.x - pFrom.x);
    const archLift = Math.max(54, Math.min(148, 56 + spanX * 0.16));
    const midY = 0.125 * (pFrom.y + pTo.y - 2) + 0.75 * (cycleTop - archLift);
    const needed = Math.ceil((minCardY - midY) + 52);
    if (needed > padTop) padTop = needed;
  }
  return snapGrid(padTop);
}

function layoutFrameUnit(frame, memberCards, internalEdges, internalLoops, heightOf) {
  const { connected, isolated } = connectedComponents(memberCards, internalEdges);
  const localPos = new Map();
  let curY = 0;
  let maxCols = 1;
  for (let i = 0; i < connected.length; i++) {
    const sub = connected[i];
    const subIds = new Set(sub.map((c) => c.id));
    const subEdges = internalEdges.filter((e) => subIds.has(e.from) && subIds.has(e.to));
    const subHasLoop = internalLoops.some((e) => subIds.has(e.from) && subIds.has(e.to));
    if (i > 0 && subHasLoop) curY = snapGrid(curY + LOOP_HEADROOM);
    const units = sub.map((c) => ({ id: c.id, code: c.code, w: CARD_WIDTH, h: heightOf(c) }));
    const res = layoutSugiyamaUnits(units, subEdges, 0, curY, FLOW_GAP_X, FLOW_GAP_Y);
    for (const c of sub) {
      const p = res.positions.get(c.id);
      if (p) localPos.set(c.id, p);
    }
    if (res.columns > maxCols) maxCols = res.columns;
    curY = snapGrid(res.maxY + FLOW_GAP_Y);
  }
  if (isolated.length) {
    const cols = Math.max(1, Math.min(Math.max(maxCols, 3), isolated.length));
    const colY = new Array(cols).fill(curY);
    const sortedIso = [...isolated].sort((a, b) => a.code.localeCompare(b.code));
    for (const c of sortedIso) {
      let bestCol = 0;
      for (let i = 1; i < cols; i++) {
        if (colY[i] < colY[bestCol]) bestCol = i;
      }
      const x = snapGrid(bestCol * (CARD_WIDTH + CARD_GAP_X));
      const y = snapGrid(colY[bestCol]);
      localPos.set(c.id, { x, y });
      colY[bestCol] = y + heightOf(c) + CARD_GAP_Y;
    }
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const c of memberCards) {
    const p = localPos.get(c.id) ?? { x: 0, y: 0 };
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x + CARD_WIDTH > maxX) maxX = p.x + CARD_WIDTH;
    if (p.y + heightOf(c) > maxY) maxY = p.y + heightOf(c);
  }
  if (!Number.isFinite(minX)) {
    minX = 0;
    minY = 0;
    maxX = CARD_WIDTH;
    maxY = 120;
  }

  const padTop = computeFrameTopPad(memberCards, internalLoops, localPos);
  const relPos = new Map();
  for (const c of memberCards) {
    const p = localPos.get(c.id) ?? { x: 0, y: 0 };
    relPos.set(c.id, {
      dx: snapGrid(FRAME_PAD_X + (p.x - minX)),
      dy: snapGrid(padTop + (p.y - minY)),
    });
  }
  const minCode = [...memberCards].map((c) => c.code).sort()[0] ?? frame.id;
  return {
    id: frame.id,
    code: minCode,
    isFrame: true,
    cards: memberCards,
    w: snapGrid((maxX - minX) + FRAME_PAD_X * 2),
    h: snapGrid((maxY - minY) + padTop + FRAME_PAD_BOTTOM),
    relPos,
  };
}

function layoutFlowComponent(compCards, compEdges, heightOf, startX, startY, frames = [], loopEdgeList = []) {
  const compIds = new Set(compCards.map((c) => c.id));
  const cardToFrame = new Map();
  const activeFrames = [];
  for (const f of frames ?? []) {
    const members = (f?.cardIds ?? []).filter((id) => compIds.has(id));
    if (!members.length) continue;
    activeFrames.push({ frame: f, memberIds: new Set(members) });
    for (const id of members) cardToFrame.set(id, f.id);
  }
  if (!activeFrames.length) {
    return layoutFlatCards(compCards, compEdges, heightOf, startX, startY);
  }

  const byId = new Map(compCards.map((c) => [c.id, c]));
  const macroUnits = [];
  const unitIdByCard = new Map();

  for (const { frame, memberIds } of activeFrames) {
    const memberCards = [...memberIds].map((id) => byId.get(id)).filter(Boolean);
    const internalEdges = compEdges.filter((e) => memberIds.has(e.from) && memberIds.has(e.to));
    const internalLoops = (loopEdgeList ?? []).filter((e) => memberIds.has(e.from) && memberIds.has(e.to));
    const unit = layoutFrameUnit(frame, memberCards, internalEdges, internalLoops, heightOf);
    macroUnits.push(unit);
    for (const c of memberCards) unitIdByCard.set(c.id, unit.id);
  }
  for (const c of compCards) {
    if (cardToFrame.has(c.id)) continue;
    macroUnits.push({
      id: c.id,
      code: c.code,
      isFrame: false,
      cards: [c],
      w: CARD_WIDTH,
      h: heightOf(c),
      relPos: new Map([[c.id, { dx: 0, dy: 0 }]]),
    });
    unitIdByCard.set(c.id, c.id);
  }

  const macroEdgeKeys = new Set();
  const macroEdges = [];
  for (const e of compEdges) {
    const u = unitIdByCard.get(e.from);
    const v = unitIdByCard.get(e.to);
    if (!u || !v || u === v) continue;
    const key = `${u}->${v}`;
    if (macroEdgeKeys.has(key)) continue;
    macroEdgeKeys.add(key);
    macroEdges.push({ from: u, to: v });
  }

  const res = layoutSugiyamaUnits(macroUnits, macroEdges, startX, startY, FRAME_MACRO_GAP_X, FRAME_MACRO_GAP_Y);
  for (const unit of macroUnits) {
    const base = res.positions.get(unit.id);
    if (!base) continue;
    for (const c of unit.cards) {
      const rel = unit.relPos.get(c.id) ?? { dx: 0, dy: 0 };
      c.x = snapGrid(base.x + rel.dx);
      c.y = snapGrid(base.y + rel.dy);
    }
  }
  return { maxY: res.maxY, columns: res.columns };
}

function connectedComponents(cards, liveEdges, frames = []) {
  const byId = new Map(cards.map((c) => [c.id, c]));
  const undir = new Map(cards.map((c) => [c.id, new Set()]));
  const framedIds = new Set();
  for (const e of liveEdges) {
    if (!byId.has(e.from) || !byId.has(e.to) || e.from === e.to) continue;
    undir.get(e.from).add(e.to);
    undir.get(e.to).add(e.from);
  }
  for (const f of frames ?? []) {
    const members = (f?.cardIds ?? []).filter((id) => byId.has(id));
    for (const id of members) framedIds.add(id);
    for (let i = 1; i < members.length; i++) {
      undir.get(members[0]).add(members[i]);
      undir.get(members[i]).add(members[0]);
    }
  }
  const seen = new Set();
  const connected = [];
  const isolated = [];
  for (const c of cards) {
    if (seen.has(c.id)) continue;
    if (undir.get(c.id).size === 0 && !framedIds.has(c.id)) {
      seen.add(c.id);
      isolated.push(c);
      continue;
    }
    const comp = [];
    const stack = [c.id];
    seen.add(c.id);
    while (stack.length) {
      const cur = stack.pop();
      comp.push(byId.get(cur));
      for (const nxt of undir.get(cur)) {
        if (!seen.has(nxt)) {
          seen.add(nxt);
          stack.push(nxt);
        }
      }
    }
    connected.push(comp);
  }
  connected.sort((a, b) => (b.length - a.length) || a[0].code.localeCompare(b[0].code));
  return { connected, isolated };
}

export async function autoFlowComponent(space, cardId, measuredHeights = null, options = {}) {
  const board = getCachedBoard(space);
  if (!board || !board.cards.length) return false;
  const anchor = board.cards.find((c) => c.id === cardId);
  if (!anchor) return false;
  const showArchived = Boolean(anchor.archived);
  const pool = board.cards.filter((c) => Boolean(c.archived) === showArchived);
  const validIds = new Set(pool.map((c) => c.id));
  const liveDepEdges = depEdges(board).filter(
    (e) => validIds.has(e.from) && validIds.has(e.to) && e.from !== e.to,
  );
  const liveLoopEdges = loopEdges(board).filter(
    (e) => validIds.has(e.from) && validIds.has(e.to) && e.from !== e.to,
  );
  const frames = boardFrames(board);
  const { connected } = connectedComponents(pool, liveDepEdges, frames);
  const comp = connected.find((list) => list.some((c) => c.id === cardId));
  if (!comp || comp.length < 2) return false;

  if (options?.recordHistory !== false) pushBoardHistory(board);
  const heightOf = (c) => measuredHeights?.get(c.id) ?? estimateCardHeight(c);
  const compIds = new Set(comp.map((c) => c.id));
  const compEdges = liveDepEdges.filter((e) => compIds.has(e.from) && compIds.has(e.to));
  const compLoops = liveLoopEdges.filter((e) => compIds.has(e.from) && compIds.has(e.to));
  const startX = snapGrid(Math.min(...comp.map((c) => c.x)));
  const startY = snapGrid(Math.min(...comp.map((c) => c.y)));
  layoutFlowComponent(comp, compEdges, heightOf, startX, startY, frames, compLoops);
  await saveBoard(board, space);
  return true;
}

export async function autoArrangeBoard(space, viewportWidth = 360, measuredHeights = null, options = {}) {
  const board = getCachedBoard(space);
  if (!board || !board.cards.length) return;
  const showArchived = Boolean(options?.archived);
  const targetCards = board.cards.filter((c) => Boolean(c.archived) === showArchived);
  if (!targetCards.length) return;
  if (options?.recordHistory !== false) pushBoardHistory(board);
  const heightOf = (c) => measuredHeights?.get(c.id) ?? estimateCardHeight(c);
  const validIds = new Set(targetCards.map((c) => c.id));
  const liveDepEdges = depEdges(board).filter(
    (e) => validIds.has(e.from) && validIds.has(e.to) && e.from !== e.to,
  );
  const liveLoopEdges = loopEdges(board).filter(
    (e) => validIds.has(e.from) && validIds.has(e.to) && e.from !== e.to,
  );
  const frames = boardFrames(board);
  const hasActiveFrames = frames.some((f) => (f?.cardIds ?? []).some((id) => validIds.has(id)));

  if (liveDepEdges.length > 0 || hasActiveFrames) {
    const { connected, isolated } = connectedComponents(targetCards, liveDepEdges, frames);
    const hasUnframedLoop = liveLoopEdges.some((e) => {
      return !frames.some((f) => (f?.cardIds ?? []).includes(e.from) && (f?.cardIds ?? []).includes(e.to));
    });
    let curY = hasUnframedLoop ? 72 : 16;
    let maxCols = 2;
    for (const comp of connected) {
      const compIds = new Set(comp.map((c) => c.id));
      const compEdges = liveDepEdges.filter((e) => compIds.has(e.from) && compIds.has(e.to));
      const compLoops = liveLoopEdges.filter((e) => compIds.has(e.from) && compIds.has(e.to));
      const res = layoutFlowComponent(comp, compEdges, heightOf, 16, curY, frames, compLoops);
      if (res.columns > maxCols) maxCols = res.columns;
      const compHasFrame = frames.some((f) => (f?.cardIds ?? []).some((id) => compIds.has(id)));
      curY = snapGrid(res.maxY + (compHasFrame ? FRAME_MACRO_GAP_Y : COMPONENT_GAP_Y));
    }

    if (isolated.length > 0) {
      const cols = Math.max(1, Math.min(maxCols, isolated.length));
      const colY = new Array(cols).fill(curY);
      const statusRank = { doing: 0, todo: 1, done: 2 };
      const sorted = [...isolated].sort((a, b) => {
        const sr = (statusRank[a.status] ?? 1) - (statusRank[b.status] ?? 1);
        return sr !== 0 ? sr : a.code.localeCompare(b.code);
      });
      for (const card of sorted) {
        let bestCol = 0;
        for (let i = 1; i < cols; i++) {
          if (colY[i] < colY[bestCol]) bestCol = i;
        }
        card.x = snapGrid(16 + bestCol * (CARD_WIDTH + CARD_GAP_X));
        card.y = snapGrid(colY[bestCol]);
        colY[bestCol] = card.y + heightOf(card) + CARD_GAP_Y;
      }
    }

    await saveBoard(board, space);
    return;
  }

  const cols = Math.max(1, Math.floor((viewportWidth - 24) / (CARD_WIDTH + CARD_GAP_X)));
  const colY = new Array(cols).fill(16);
  const statusRank = { doing: 0, todo: 1, done: 2 };
  const sorted = [...targetCards].sort((a, b) => {
    const sr = (statusRank[a.status] ?? 1) - (statusRank[b.status] ?? 1);
    if (sr !== 0) return sr;
    return a.code.localeCompare(b.code);
  });
  for (const card of sorted) {
    let bestCol = 0;
    for (let i = 1; i < cols; i++) {
      if (colY[i] < colY[bestCol]) bestCol = i;
    }
    card.x = snapGrid(16 + bestCol * (CARD_WIDTH + CARD_GAP_X));
    card.y = snapGrid(colY[bestCol]);
    colY[bestCol] = card.y + heightOf(card) + CARD_GAP_Y;
  }
  board.pan = { x: 0, y: 0 };
  await saveBoard(board, space);
}

export function resolveTerminalPaneAt(pos, panelBounds) {
  if (!pos || !panelBounds) return null;
  // Still inside the canvas panel: not a terminal target.
  if (
    pos.x >= panelBounds.x - 2 &&
    pos.x <= panelBounds.x + panelBounds.width + 2 &&
    pos.y >= panelBounds.y - 2 &&
    pos.y <= panelBounds.y + panelBounds.height + 2
  ) {
    return null;
  }
  const space = spaces().find((s) => s.active);
  const activeTab = space?.tabs?.find((t) => t.active);
  if (!activeTab) return null;
  const tabPanes = panes().filter((p) => p.tab === activeTab.id && p.terminal);
  if (!tabPanes.length) return null;

  const drag = getDragState();
  const validPaneIds = new Set(tabPanes.map((p) => p.pane));
  const candidates = [];
  for (const [paneId, b] of drag.paneBounds.entries()) {
    if (!validPaneIds.has(paneId)) continue;
    if (
      pos.x >= b.x - 4 &&
      pos.x <= b.x + b.width + 4 &&
      pos.y >= b.y - 4 &&
      pos.y <= panelBounds.y + panelBounds.height + 8
    ) {
      candidates.push(b);
    }
  }
  if (candidates.length) {
    candidates.sort((a, b) => b.y - a.y);
    return candidates[0];
  }

  // Fallback when pane header bounds haven't populated yet (e.g. single pane or other layout):
  if (
    pos.x < panelBounds.x - 8 &&
    pos.y >= panelBounds.y - 4 &&
    pos.y <= panelBounds.y + panelBounds.height + 4
  ) {
    const f = focused();
    const target = tabPanes.find((p) => p.pane === f?.pane) ?? tabPanes[0];
    if (target) {
      return {
        pane: target.pane,
        terminal: target.terminal,
        tab: target.tab,
        label: target.name || target.program?.name || target.title || target.terminal,
      };
    }
  }
  return null;
}

export function pasteCardReferenceToPane(space, board, card, targetPane, cx) {
  const refText = formatCardReference(board, card);
  const targetLabel = targetPane?.label || targetPane?.terminal || "terminal";
  if (isDetachedWindow()) {
    cx.spawn(async (cx) => {
      try {
        const live = getCachedBoard(space);
        const fresh = live?.cards.find((c) => c.id === card.id);
        await syncCardMarkdown(fresh ? live : board, fresh ?? card, space);
      } catch {
        // Best-effort markdown sync before paste.
      }
      pasteTextToMainWindowTerminal(
        getPrimaryAppHome(),
        refText,
        `Card #${card.code} referenciado`,
        card.title,
        cx,
      );
    });
    return;
  }
  cx.spawn(async (cx) => {
    try {
      if (targetPane?.terminal) {
        await assignCardAgent(space, card.id, targetPane.terminal, targetLabel);
      }
      // The board may have been reloaded since the drag started; never write a stale card.
      const live = getCachedBoard(space);
      const fresh = live?.cards.find((c) => c.id === card.id);
      await syncCardMarkdown(fresh ? live : board, fresh ?? card, space);
    } catch {
      // Best-effort link and markdown sync before paste.
    }
    cx.write_to_clipboard(refText);
    if (targetPane?.pane) {
      run("pane.focus", { pane: targetPane.pane });
    } else if (targetPane?.terminal) {
      run("pane.focus", { terminal: targetPane.terminal });
    }
    await cx.sleep(40);
    run("terminal.paste");
    notify({
      title: `Card #${card.code} referenciado`,
      body: `${card.title} → ${targetLabel}`,
      level: "info",
      timeout: 2400,
    });
  });
}

export function pasteSkillReferenceToPane(space, targetPane, cx, skill = null) {
  const slug = skill?.id || "herdr-canvas";
  const refText = formatSkillReference(space, skill);
  const targetLabel = targetPane?.label || targetPane?.terminal || "terminal";
  if (isDetachedWindow()) {
    pasteTextToMainWindowTerminal(
      getPrimaryAppHome(),
      refText,
      `Skill ${slug} colada`,
      slug === "herdr-canvas" ? (space?.name || "Canvas") : skill?.displayFile || slug,
      cx,
    );
    return;
  }
  cx.spawn(async (cx) => {
    cx.write_to_clipboard(refText);
    if (targetPane?.pane) {
      run("pane.focus", { pane: targetPane.pane });
    } else if (targetPane?.terminal) {
      run("pane.focus", { terminal: targetPane.terminal });
    }
    await cx.sleep(40);
    run("terminal.paste");
    notify({
      title: `Skill ${slug} colada`,
      body: `${slug === "herdr-canvas" ? (space?.name || "Canvas") : skill?.displayFile || slug} → ${targetLabel}`,
      level: "info",
      timeout: 2400,
    });
  });
}

export function openCardCountForSpace(spaceId) {
  const board = storeState().boards.get(spaceId);
  if (!board) return 0;
  return board.cards.filter((c) => !c.archived && c.status !== "done").length;
}

export function currentCanvasRev() {
  return shared("canvas.rev") ?? 0;
}
