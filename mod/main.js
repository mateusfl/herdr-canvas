// Space Canvas panel: spatial 2D card board per space with right-drag-to-terminal references.
import { View, div, svg, PathBuilder, Background } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { spaces, theme, settings, props, openOverlay, closeOverlay, watchFolder, notify, checking, setWindowTitle, window as appWindow } from "herdr";
import {
  CARD_WIDTH,
  GRID_SNAP,
  CARD_TYPES,
  MIN_ZOOM,
  MAX_ZOOM,
  clampZoom,
  snapGrid,
  withAlpha,
  typeMeta,
  nextStatus,
  getDragState,
  clearDragState,
  getCachedBoard,
  getBoardGraphIndex,
  computeImpactChain,
  buildLiveAgentMap,
  focusAgentTerminal,
  unassignCardAgent,
  boardFrames,
  createFrame,
  getFullscreenOverlayId,
  setFullscreenOverlayId,
  pushBoardHistory,
  undoBoard,
  redoBoard,
  boardEdges,
  isLoopEdge,
  loopEdges,
  hasDepPath,
  loadBoard,
  refreshRemoteBoard,
  saveBoard,
  reloadBoardIfExternalChange,
  updateCard,
  deleteCards,
  archiveCards,
  connectCards,
  disconnectEdge,
  autoArrangeBoard,
  autoFlowComponent,
  estimateCardHeight,
  boardsDir,
  cardDirForBoard,
  ensureCanvasDir,
  getPrimaryAppHome,
  setPrimaryAppHome,
  setDetachedWindow,
  formatCardReference,
  syncCardMarkdown,
  syncExternalMarkdownChanges,
  resolveTerminalPaneAt,
  pasteCardReferenceToPane,
  pasteSkillReferenceToPane,
  maxZ,
  currentCanvasRev,
  nextStoreChange,
  drainPanelActions,
} from "./store.js";
import { initEditor, renderEditor } from "./editor.js";
import { initMenu, renderMenu } from "./menu.js";
import { initTemplates, renderTemplates } from "./templates.js";
import { initSkills, renderSkills } from "./skills.js";
import {
  isPopoutRunning,
  launchPopoutWindow,
  popoutHomeFor,
  readMainWindowActiveSpace,
  redockToMainWindow,
} from "./popout.js";
import { initFrameEditor, renderFrameEditor } from "./frame_editor.js";
import { initLoopEditor, renderLoopEditor } from "./loop_editor.js";

const GRID_STEP = 120;

function parseHexRgb(color) {
  const c = String(color ?? "").trim();
  if (/^#[0-9a-fA-F]{6,8}$/.test(c)) {
    return [
      parseInt(c.slice(1, 3), 16),
      parseInt(c.slice(3, 5), 16),
      parseInt(c.slice(5, 7), 16),
    ];
  }
  if (/^#[0-9a-fA-F]{3}$/.test(c)) {
    return [
      parseInt(c[1] + c[1], 16),
      parseInt(c[2] + c[2], 16),
      parseInt(c[3] + c[3], 16),
    ];
  }
  return [160, 160, 180];
}

function lerpHexColor(hexA, hexB, t, alphaHex = "ff") {
  const k = Math.max(0, Math.min(1, t));
  const [r1, g1, b1] = parseHexRgb(hexA);
  const [r2, g2, b2] = parseHexRgb(hexB);
  const r = Math.round(r1 + (r2 - r1) * k).toString(16).padStart(2, "0");
  const g = Math.round(g1 + (g2 - g1) * k).toString(16).padStart(2, "0");
  const b = Math.round(b1 + (b2 - b1) * k).toString(16).padStart(2, "0");
  return `#${r}${g}${b}${alphaHex}`;
}

function evalCubic(x0, y0, c1x, c1y, c2x, c2y, x1, y1, t) {
  const mt = 1 - t;
  const mt2 = mt * mt;
  const t2 = t * t;
  return [
    mt2 * mt * x0 + 3 * mt2 * t * c1x + 3 * mt * t2 * c2x + t2 * t * x1,
    mt2 * mt * y0 + 3 * mt2 * t * c1y + 3 * mt * t2 * c2y + t2 * t * y1,
  ];
}

function evalCubicTangent(x0, y0, c1x, c1y, c2x, c2y, x1, y1, t) {
  const mt = 1 - t;
  const dx =
    3 * mt * mt * (c1x - x0) +
    6 * mt * t * (c2x - c1x) +
    3 * t * t * (x1 - c2x);
  const dy =
    3 * mt * mt * (c1y - y0) +
    6 * mt * t * (c2y - c1y) +
    3 * t * t * (y1 - c2y);
  const len = Math.hypot(dx, dy);
  if (len > 1e-4) return [dx / len, dy / len];
  const flen = Math.hypot(x1 - x0, y1 - y0) || 1;
  return [(x1 - x0) / flen, (y1 - y0) / flen];
}

function buildTaperedWavePolygon(g, t0, t1, waveStart, waveLen, maxHalfW, steps = 12) {
  const left = [];
  const right = [];
  for (let s = 0; s <= steps; s++) {
    const ts = t0 + ((t1 - t0) * s) / steps;
    const [px, py] = evalCubic(g.x0, g.y0, g.c1x, g.c1y, g.c2x, g.c2y, g.lx1, g.ly1, ts);
    const [tx, ty] = evalCubicTangent(g.x0, g.y0, g.c1x, g.c1y, g.c2x, g.c2y, g.lx1, g.ly1, ts);
    const nx = -ty;
    const ny = tx;
    const u = Math.max(0, Math.min(1, (ts - waveStart) / waveLen));
    const endClip = Math.max(0, Math.min(1, ts / 0.06, (0.96 - ts) / 0.06));
    const profile = Math.pow(Math.sin(Math.PI * u), 1.25) * endClip;
    const r = maxHalfW * profile;
    left.push([px + nx * r, py + ny * r]);
    right.push([px - nx * r, py - ny * r]);
  }
  const poly = new Array(left.length + right.length);
  for (let i = 0; i < left.length; i++) poly[i] = left[i];
  for (let i = 0; i < right.length; i++) poly[left.length + i] = right[right.length - 1 - i];
  return poly;
}

function alphaByteHex(factor) {
  return Math.max(0, Math.min(255, Math.round(factor * 255)))
    .toString(16)
    .padStart(2, "0");
}

let CACHED_UNIT_RECT = null;
function getUnitRectPath() {
  if (!CACHED_UNIT_RECT) {
    CACHED_UNIT_RECT = PathBuilder.fill()
      .move_to("0%", "0%")
      .line_to("100%", "0%")
      .line_to("100%", "100%")
      .line_to("0%", "100%")
      .close()
      .build();
  }
  return CACHED_UNIT_RECT;
}

function featheredGlowStrip(color, centerAlphaHex, widthPx, heightPx = null) {
  const transparent = withAlpha(color, "00");
  const center = withAlpha(color, centerAlphaHex);
  const canGrad =
    typeof window?.paint_path === "function" && typeof Background?.linear_gradient === "function";
  if (!canGrad) {
    const fallback = div().w(widthPx).bg(center);
    return heightPx !== null ? fallback.h(heightPx) : fallback.h_full();
  }
  const rect = getUnitRectPath();
  const halfW = Math.max(2, Math.round(widthPx / 2));
  const row = h_flex().w(halfW * 2);
  if (heightPx !== null) row.h(heightPx);
  else row.h_full();
  return row
    .child(
      div()
        .relative()
        .w(halfW)
        .h_full()
        .child(
          window
            .paint_path(rect, Background.linear_gradient(90, transparent, center))
            .absolute()
            .inset_0(),
        ),
    )
    .child(
      div()
        .relative()
        .w(halfW)
        .h_full()
        .child(
          window
            .paint_path(rect, Background.linear_gradient(90, center, transparent))
            .absolute()
            .inset_0(),
        ),
    );
}

// Continuous wave on outgoing edges of 'doing' cards.
const DOING_WAVE = {
  periodMs: 1900, waveLen: 0.36, fadeIn: 0.08, fadeOut: 0.08,
  glowAlpha: 0.28, coreAlpha: 0.94, glowMinW: 3.4, glowW: 5.2, coreMinW: 1.5, coreW: 2.3,
};
// One-shot "unlocked" pulse (card done / loop passed), slightly bolder than the doing wave.
const UNLOCK_WAVE = {
  durationMs: 1150, waveLen: 0.44, fadeIn: 0.08, fadeOut: 0.18,
  glowAlpha: 0.36, coreAlpha: 1, glowMinW: 4.4, glowW: 6.8, coreMinW: 1.9, coreW: 2.9,
};

function isPulseLive(pulse, now) {
  return now - pulse.startedAt < pulse.durationMs;
}

// Appends one frame (phase 0..1) of a tapered wave on item.geom into the color-keyed path buckets.
function addTaperedWave(glowBuckets, coreBuckets, item, phase, style) {
  const halfLen = style.waveLen / 2;
  const center = -halfLen * 0.45 + phase * (0.96 + halfLen * 0.9);
  const waveStart = center - halfLen;
  const t0 = Math.max(0, waveStart);
  const t1 = Math.min(0.96, center + halfLen);
  if (t1 - t0 <= 0.015) return;

  const env = Math.min(1, phase / style.fadeIn, (1 - phase) / style.fadeOut);
  if (env <= 0.02) return;

  const scale = Math.max(0.65, item.cz || 1);
  const layers = [
    [glowBuckets, style.glowAlpha, Math.max(style.glowMinW, style.glowW * scale)],
    [coreBuckets, style.coreAlpha, Math.max(style.coreMinW, style.coreW * scale)],
  ];
  for (const [buckets, alpha, halfW] of layers) {
    const color = withAlpha(item.color, alphaByteHex(alpha * env));
    let builder = buckets.get(color);
    if (!builder) { builder = PathBuilder.fill(); buckets.set(color, builder); }
    builder.add_polygon(buildTaperedWavePolygon(item.geom, t0, t1, waveStart, style.waveLen, halfW, 12), true);
  }
}

function normalizeSearch(text) {
  return String(text ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

// Code hits rank before title hits and body hits, so "#C-05" lands on that card
// rather than on another one that merely references it.
function searchCards(cards, query) {
  const needle = normalizeSearch(query).trim();
  if (!needle) return [];
  const codeNum = (card) => Number(String(card.code).replace(/\D/g, "")) || 0;
  const hits = [];
  for (const card of cards) {
    const fields = [`#${card.code}`, card.title, card.body];
    const rank = fields.findIndex((field) => normalizeSearch(field).includes(needle));
    if (rank >= 0) hits.push({ card, rank });
  }
  hits.sort((a, b) => a.rank - b.rank || codeNum(a.card) - codeNum(b.card));
  return hits.map((hit) => hit.card);
}

const FLOW_CHANNELS = new Map();
let flowChannelSeq = 0;

class EdgeFlowLayer extends View {
  init(p, cx) {
    this.flowKey = p?.flowKey ?? null;
    this.alive = true;
    this.hasPainted = false;
    if (checking() || !this.flowKey) return;
    cx.spawn(async (cx) => {
      while (this.alive) {
        const st = FLOW_CHANNELS.get(this.flowKey);
        if (!st) return;
        if (st.pulses.length) {
          const now = Date.now();
          st.pulses = st.pulses.filter((pulse) => isPulseLive(pulse, now));
          if (!st.pulses.length && !st.edges.length) st.active = false;
        }
        if (!st.active || st.paused || appWindow()?.visible === false) {
          if (this.hasPainted) {
            this.hasPainted = false;
            cx.notify();
          }
          await new Promise((resolve) => {
            st.wake = resolve;
          });
          const cur = FLOW_CHANNELS.get(this.flowKey);
          if (cur) cur.wake = null;
          continue;
        }
        this.hasPainted = true;
        cx.notify();
        await cx.sleep(33);
      }
    });
  }

  close() {
    this.alive = false;
    const st = FLOW_CHANNELS.get(this.flowKey);
    if (st?.wake) {
      const fn = st.wake;
      st.wake = null;
      fn();
    }
  }

  render() {
    const st = FLOW_CHANNELS.get(this.flowKey);
    if (!st || !st.active || st.paused || typeof window?.paint_path !== "function") {
      return div().size_full();
    }

    const now = Date.now();
    const glowBuckets = new Map();
    const coreBuckets = new Map();

    const doingPhase = (now % DOING_WAVE.periodMs) / DOING_WAVE.periodMs;
    for (const item of st.edges) {
      addTaperedWave(glowBuckets, coreBuckets, item, doingPhase, DOING_WAVE);
    }
    for (const pulse of st.pulses) {
      if (!isPulseLive(pulse, now)) continue;
      const phase = Math.max(0, (now - pulse.startedAt) / pulse.durationMs);
      addTaperedWave(glowBuckets, coreBuckets, pulse, phase, UNLOCK_WAVE);
    }

    const paints = [];
    for (const [color, builder] of glowBuckets.entries()) {
      paints.push(window.paint_path(builder.build(), color).absolute().inset_0());
    }
    for (const [color, builder] of coreBuckets.entries()) {
      paints.push(window.paint_path(builder.build(), color).absolute().inset_0());
    }
    return div().size_full().children(paints);
  }
}

export default class Canvas extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.role = p.role ?? "panel";
    if (this.role === "editor") {
      initEditor(this, p, cx);
      return;
    }
    if (this.role === "menu") {
      initMenu(this, p, cx);
      return;
    }
    if (this.role === "loop") {
      initLoopEditor(this, p, cx);
      return;
    }
    if (this.role === "templates") {
      initTemplates(this, p, cx);
      return;
    }
    if (this.role === "skills") {
      initSkills(this, p, cx);
      return;
    }
    if (this.role === "frame") {
      initFrameEditor(this, p, cx);
      return;
    }

    this.isFullscreen = Boolean(p.fullscreen);
    this.isDetached = Boolean(p.detached);
    this.followMainSpace = true;
    this.syncedSpaceId = null;
    this.mainSyncTimer = null;
    this.mainSyncInFlight = false;
    this.popoutBusy = false;
    this.popoutActive = false;
    this.popoutStatusTimer = null;
    this.popoutStatusInFlight = false;
    this.overlayId = p.overlay ?? null;
    if (this.isDetached) {
      setDetachedWindow(true);
      if (p.primaryHome) setPrimaryAppHome(p.primaryHome);
    } else if (!this.isFullscreen) {
      setDetachedWindow(false);
    }
    this.spaceId = null;
    this.selectedIds = new Set();
    this.filterType = p.filterType ?? "all";
    this.hideDone = Boolean(p.hideDone);
    this.viewArchived = Boolean(p.viewArchived);
    this.size = { width: 368, height: 600 };
    this.stageSize = { width: 368, height: 500 };
    this.panelBounds = null;
    this.stageBounds = null;
    this.cardScreenHeights = new Map();
    this.cardWorldHeights = new Map();
    this.lastMeasuredZoom = 1;
    this.cardDrag = null;
    this.panDrag = null;
    this.selectBox = null;
    this.connectFromId = null;
    this.connectDrag = null;
    this.connectCursor = null;
    this.hoveredCardId = null;
    this.hoveredEdgeId = null;
    this.panSaveTimer = null;
    this.lastDragNotifyAt = 0;
    this.pendingDragNotifyTimer = null;
    this.mdWatch = null;
    this.boardsWatch = null;
    this.alive = true;
    this.handle = cx.focus_handle();
    this.flowKey = null;
    this.flowState = null;
    this.flowLayer = null;
    this.transitionsReady = false;
    this.prevCardStatuses = new Map();
    this.prevLoopPassed = new Map();
    this.unlockPulses = new Map();
    this.searchOpen = false;
    this.searchQuery = "";
    this.searchIndex = 0;
    this.searchInput = null;
    this.impactFocus = false;

    if (checking()) return;
    this.initSearchInput();
    this.flowKey = `flow_${++flowChannelSeq}`;
    this.flowState = { edges: [], pulses: [], active: false, paused: false, wake: null };
    FLOW_CHANNELS.set(this.flowKey, this.flowState);
    this.flowLayer = cx.new(EdgeFlowLayer, { flowKey: this.flowKey });
    if (this.isFullscreen) {
      setFullscreenOverlayId(this.overlayId || "canvas-fullscreen");
      cx.timer.after(20, () => {
        if (this.alive) this.handle?.focus();
      });
    }
    this.startBoardsWatch(cx);
    this.remotePollTimer = cx.timer.every(3000, (cx) => {
      if (!this.alive || this.remotePollInFlight) return;
      const space = spaces().find((s) => s.id === this.spaceId);
      if (!space?.machine) return;
      this.remotePollInFlight = true;
      cx.spawn(async (cx) => {
        try {
          if (await refreshRemoteBoard(space)) cx.notify();
        } finally {
          this.remotePollInFlight = false;
        }
      });
    });
    this.startStoreListener(cx);
    if (this.isDetached) {
      this.startMainSpaceSync(cx);
    } else if (!this.isFullscreen) {
      this.startPopoutStatusPoll(cx);
    }
    const active = this.resolveTargetSpace();
    if (active) this.switchSpace(active, cx);
  }

  close() {
    this.alive = false;
    if (this.flowState) {
      this.flowState.active = false;
      this.flowState.edges = [];
      this.flowState.pulses = [];
      const fn = this.flowState.wake;
      this.flowState.wake = null;
      fn?.();
    }
    if (this.flowKey) {
      FLOW_CHANNELS.delete(this.flowKey);
      this.flowKey = null;
    }
    this.flowLayer?.release();
    this.flowLayer = null;
    if (this.isFullscreen) {
      const myKey = this.overlayId || "canvas-fullscreen";
      if (getFullscreenOverlayId() === myKey) {
        setFullscreenOverlayId(null);
      }
    }
    this.panSaveTimer?.cancel?.();
    this.panSaveTimer = null;
    this.pendingDragNotifyTimer?.cancel?.();
    this.pendingDragNotifyTimer = null;
    this.mainSyncTimer?.cancel?.();
    this.mainSyncTimer = null;
    this.popoutStatusTimer?.cancel?.();
    this.popoutStatusTimer = null;
    this.remotePollTimer?.cancel?.();
    this.remotePollTimer = null;
    this.stopWatch();
    this.stopBoardsWatch();
    this.titleInput?.release();
    this.bodyInput?.release();
    this.searchInput?.release();
    this.searchInput = null;
    this.frameTitleInput?.release();
    this.frameTitleInput = null;
  }

  toggleFullscreen(cx) {
    if (checking()) return;
    if (this.isFullscreen) {
      const oid = this.overlayId ?? props()?.overlay;
      setFullscreenOverlayId(null);
      if (oid) closeOverlay(oid);
      return;
    }
    const existing = getFullscreenOverlayId();
    if (existing) {
      setFullscreenOverlayId(null);
      closeOverlay(existing);
      cx.notify();
      return;
    }
    const id = openOverlay({
      mod: "canvas",
      kind: "window",
      key: "canvas-fullscreen",
      frame: "none",
      width: 1,
      height: 1,
      at: { x: 0, y: 0 },
      props: {
        role: "panel",
        fullscreen: true,
        filterType: this.filterType,
        hideDone: this.hideDone,
        viewArchived: this.viewArchived,
      },
    });
    if (id) setFullscreenOverlayId(id);
    cx.notify();
  }

  requestInteractiveNotify(cx, intervalMs = 16) {
    const now = Date.now();
    const elapsed = now - this.lastDragNotifyAt;
    if (elapsed >= intervalMs) {
      this.pendingDragNotifyTimer?.cancel?.();
      this.pendingDragNotifyTimer = null;
      this.lastDragNotifyAt = now;
      cx.notify();
      return;
    }
    if (!this.pendingDragNotifyTimer) {
      const wait = Math.max(4, intervalMs - elapsed);
      this.pendingDragNotifyTimer = cx.timer.after(wait, (cx) => {
        this.pendingDragNotifyTimer = null;
        if (!this.alive) return;
        this.lastDragNotifyAt = Date.now();
        cx.notify();
      });
    }
  }

  flushInteractiveNotify(cx) {
    this.pendingDragNotifyTimer?.cancel?.();
    this.pendingDragNotifyTimer = null;
    this.lastDragNotifyAt = Date.now();
    cx.notify();
  }

  startStoreListener(cx) {
    cx.spawn(async (cx) => {
      while (this.alive) {
        await nextStoreChange();
        if (!this.alive) break;
        // A panel paused behind the fullscreen canvas leaves queued actions to it.
        const paused = !this.isFullscreen && Boolean(getFullscreenOverlayId());
        for (const action of paused ? [] : drainPanelActions()) {
          if (action.kind === "pasteCard") {
            pasteCardReferenceToPane(action.space, action.board, action.card, action.target, cx);
          } else if (action.kind === "pasteSkill") {
            pasteSkillReferenceToPane(action.space, action.target, cx, action.skill);
          } else if (action.kind === "startConnect") {
            this.connectFromId = action.cardId;
            this.connectDrag = null;
            this.handle?.focus();
          } else if (action.kind === "clearSelection") {
            this.selectedIds.clear();
          } else if (action.kind === "focusCreatedCards") {
            // Filters could hide part of the new block and drop it from the selection.
            this.viewArchived = false;
            this.filterType = "all";
            this.selectedIds = new Set(action.ids);
            this.handle?.focus();
          } else if (action.kind === "focusAgent") {
            focusAgentTerminal(action.terminal, action.hasPane);
          } else if (action.kind === "autoFlowComponent") {
            const liveSpace = spaces().find((s) => s.id === action.spaceId) ?? spaces().find((s) => s.active);
            if (liveSpace) {
              cx.spawn(async (cx) => {
                await autoFlowComponent(liveSpace, action.cardId, this.cardWorldHeights);
                cx.notify();
              });
            }
          }
        }
        cx.notify();
      }
    });
  }

  stopBoardsWatch() {
    this.boardsWatch?.pending?.cancel();
    this.boardsWatch = null;
  }

  resolveTargetSpace() {
    const all = spaces();
    if (this.isDetached) {
      if (this.syncedSpaceId) {
        const synced = all.find((s) => s.id === this.syncedSpaceId);
        if (synced) return synced;
      }
      return all.find((s) => s.active) ?? all[0] ?? null;
    }
    return all.find((s) => s.active) ?? null;
  }

  pollMainActiveSpace(cx) {
    if (!this.alive || !this.isDetached || !this.followMainSpace || this.mainSyncInFlight) return;
    if (appWindow()?.visible === false) return;
    this.mainSyncInFlight = true;
    cx.spawn(async (cx) => {
      try {
        const info = await readMainWindowActiveSpace(getPrimaryAppHome());
        if (!this.alive || !this.followMainSpace || !info?.spaceId) return;
        if (info.spaceId !== this.syncedSpaceId) {
          this.syncedSpaceId = info.spaceId;
          const next = spaces().find((s) => s.id === info.spaceId);
          if (next) this.switchSpace(next, cx);
          cx.notify();
        }
      } finally {
        this.mainSyncInFlight = false;
      }
    });
  }

  startMainSpaceSync(cx) {
    if (checking() || !this.isDetached || this.mainSyncTimer) return;
    this.pollMainActiveSpace(cx);
    this.mainSyncTimer = cx.timer.every(450, (cx) => {
      this.pollMainActiveSpace(cx);
    });
  }

  pollPopoutStatus(cx) {
    if (!this.alive || this.isDetached || this.isFullscreen || this.popoutStatusInFlight) return;
    if (appWindow()?.visible === false) return;
    this.popoutStatusInFlight = true;
    cx.spawn(async (cx) => {
      try {
        const running = await isPopoutRunning(popoutHomeFor(getPrimaryAppHome()));
        if (this.alive && running !== this.popoutActive) {
          this.popoutActive = running;
          cx.notify();
        }
      } finally {
        this.popoutStatusInFlight = false;
      }
    });
  }

  startPopoutStatusPoll(cx) {
    if (checking() || this.isDetached || this.isFullscreen || this.popoutStatusTimer) return;
    this.pollPopoutStatus(cx);
    this.popoutStatusTimer = cx.timer.every(4000, (cx) => {
      this.pollPopoutStatus(cx);
    });
  }

  launchDetachedWindow(cx) {
    if (this.popoutBusy || checking()) return;
    this.popoutBusy = true;
    cx.spawn(async (cx) => {
      try {
        const res = await launchPopoutWindow(getPrimaryAppHome());
        if (this.alive && res?.ok) {
          this.popoutActive = true;
          cx.notify();
        }
      } finally {
        this.popoutBusy = false;
      }
    });
  }

  startBoardsWatch(cx) {
    if (checking() || this.boardsWatch) return;
    const dir = boardsDir();
    const watch = { dir };
    this.boardsWatch = watch;
    cx.spawn(async (cx) => {
      try {
        await ensureCanvasDir(dir);
        while (this.boardsWatch === watch) {
          watch.pending = watchFolder(dir);
          const paths = await watch.pending;
          if (!paths?.length || this.boardsWatch !== watch) continue;
          const liveSpace = spaces().find((s) => s.id === this.spaceId);
          if (!liveSpace) continue;
          const changed = await reloadBoardIfExternalChange(liveSpace, paths);
          if (changed && this.boardsWatch === watch) cx.notify();
        }
      } catch {
        if (this.boardsWatch === watch) this.boardsWatch = null;
      }
    });
  }

  switchSpace(space, cx) {
    if (!space?.id || this.spaceId === space.id) return;
    this.spaceId = space.id;
    if (this.isDetached && !checking()) {
      setWindowTitle(`Herdr Canvas — ${space.name || space.id}`);
    }
    this.selectedIds.clear();
    this.viewArchived = false;
    this.cardDrag = null;
    this.panDrag = null;
    this.selectBox = null;
    this.connectFromId = null;
    this.connectDrag = null;
    this.hoveredCardId = null;
    this.hoveredEdgeId = null;
    this.resetSearch();
    this.impactFocus = false;
    this.cardScreenHeights.clear();
    this.cardWorldHeights.clear();
    this.resetUnlockTracking();
    this.stopWatch();
    getCachedBoard(space);
    cx.spawn(async (cx) => {
      const board = await loadBoard(space);
      if (this.spaceId !== space.id) return;
      this.transitionsReady = true;
      this.startWatch(space, board, cx);
      cx.notify();
    });
  }

  resetUnlockTracking() {
    this.transitionsReady = false;
    this.prevCardStatuses.clear();
    this.prevLoopPassed.clear();
    this.unlockPulses.clear();
  }

  // Diffs the board against the previous render, so every write path (panel, overlays, CLI) is covered.
  // Cards and loops seen for the first time only seed the baseline.
  trackUnlockTransitions(board, graphIndex) {
    const now = Date.now();
    for (const [edgeId, pulse] of this.unlockPulses) {
      if (!isPulseLive(pulse, now)) this.unlockPulses.delete(edgeId);
    }

    const unlockedIds = new Set();
    const statuses = new Map();
    for (const card of board.cards ?? []) {
      const status = card.status ?? "todo";
      const prev = this.prevCardStatuses.get(card.id);
      if (status === "done" && prev !== undefined && prev !== "done") unlockedIds.add(card.id);
      statuses.set(card.id, status);
    }
    const loopPassed = new Map();
    for (const edge of graphIndex.loops) {
      const passed = Boolean(edge.passed || statuses.get(edge.from) === "done");
      if (passed && this.prevLoopPassed.get(edge.id) === false) unlockedIds.add(edge.from);
      loopPassed.set(edge.id, passed);
    }
    this.prevCardStatuses = statuses;
    this.prevLoopPassed = loopPassed;

    if (!unlockedIds.size) return;
    for (const edge of graphIndex.deps) {
      if (unlockedIds.has(edge.from)) {
        this.unlockPulses.set(edge.id, { startedAt: now, durationMs: UNLOCK_WAVE.durationMs });
      }
    }
  }

  stopWatch() {
    this.mdWatch?.pending?.cancel();
    this.mdWatch = null;
  }

  startWatch(space, board, cx) {
    if (checking() || !board) return;
    if (space.machine) return;
    const dir = cardDirForBoard(board);
    this.stopWatch();
    const watch = { dir, spaceId: space.id };
    this.mdWatch = watch;
    cx.spawn(async (cx) => {
      try {
        while (this.mdWatch === watch && this.spaceId === space.id) {
          watch.pending = watchFolder(dir);
          const paths = await watch.pending;
          if (!paths?.length || this.mdWatch !== watch) continue;
          const liveSpace = spaces().find((s) => s.id === space.id) ?? space;
          const changed = await syncExternalMarkdownChanges(board, liveSpace, paths);
          if (changed && this.mdWatch === watch) cx.notify();
        }
      } catch {
        // Directory may not exist until the first card is created; that's fine.
        if (this.mdWatch === watch) this.mdWatch = null;
      }
    });
  }

  schedulePanSave(board, space, cx) {
    if (checking()) return;
    this.panSaveTimer?.cancel?.();
    const stamp = Date.now();
    this.lastPanAt = stamp;
    this.panSaveTimer = cx.timer.after(350, (cx) => {
      this.panSaveTimer = null;
      if (!this.alive || this.lastPanAt !== stamp) return;
      cx.spawn(async () => {
        await saveBoard(board, space);
      });
    });
  }

  openNewCard(space, options = {}) {
    if (!space) return;
    openOverlay({
      mod: "canvas",
      kind: "dialog",
      width: 560,
      height: 690,
      props: {
        role: "editor",
        spaceId: space.id,
        initialType: options.type ?? (this.filterType !== "all" ? this.filterType : "idea"),
        initialX: options.x,
        initialY: options.y,
        viewportWidth: this.stageSize.width || this.size.width || 368,
      },
    });
  }

  openTemplates(space, at) {
    if (!space) return;
    openOverlay({
      mod: "canvas",
      kind: "popup",
      width: 280,
      at,
      props: {
        role: "templates",
        spaceId: space.id,
        viewportWidth: this.stageSize.width || this.size.width || 368,
      },
    });
  }

  openSkills(space, at) {
    openOverlay({
      mod: "canvas",
      kind: "popup",
      width: 320,
      at,
      props: {
        role: "skills",
        spaceId: space?.id ?? null,
      },
    });
  }

  openFrameEditor(space, frame) {
    if (!space || !frame) return;
    openOverlay({
      mod: "canvas",
      kind: "dialog",
      width: 380,
      height: 240,
      props: { role: "frame", spaceId: space.id, frameId: frame.id },
    });
  }

  openEditCard(space, card) {
    if (!space || !card) return;
    openOverlay({
      mod: "canvas",
      kind: "dialog",
      width: 560,
      height: 690,
      props: { role: "editor", spaceId: space.id, cardId: card.id },
    });
  }

  openLoopEditor(space, edge) {
    if (!space || !edge) return;
    openOverlay({
      mod: "canvas",
      kind: "dialog",
      width: 480,
      height: 500,
      props: { role: "loop", spaceId: space.id, edgeId: edge.id },
    });
  }

  boardZoom(board) {
    return clampZoom(board?.zoom ?? 1);
  }

  cardWorldHeight(card, graphIndex = null) {
    return (
      this.cardWorldHeights.get(card.id) ??
      graphIndex?.estHeightByCardId?.get(card.id) ??
      estimateCardHeight(card)
    );
  }

  cardScreenHeight(card, cz, graphIndex = null) {
    if (cz < 0.68) {
      return Math.max(20, Math.round(this.cardWorldHeight(card, graphIndex) * cz));
    }
    return this.cardScreenHeights.get(card.id) ?? Math.round(this.cardWorldHeight(card, graphIndex) * cz);
  }

  zoomToSelectionOrReset(board, space, cx) {
    if (!board || !space) return;
    const selected = [...this.selectedIds]
      .map((id) => board.cards.find((c) => c.id === id))
      .filter(Boolean);
    if (selected.length > 0) {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const c of selected) {
        const h = this.cardWorldHeight(c);
        if (c.x < minX) minX = c.x;
        if (c.y < minY) minY = c.y;
        if (c.x + CARD_WIDTH > maxX) maxX = c.x + CARD_WIDTH;
        if (c.y + h > maxY) maxY = c.y + h;
      }
      const cxWorld = (minX + maxX) / 2;
      const cyWorld = (minY + maxY) / 2;
      const stageW = Math.max(240, this.stageSize.width || this.size.width || 368);
      const stageH = Math.max(240, this.stageSize.height || (this.size.height - 100) || 480);
      board.zoom = 1;
      board.pan.x = Math.round(stageW / 2 - cxWorld);
      board.pan.y = Math.round(stageH / 2 - cyWorld);
      this.cardScreenHeights.clear();
      this.lastMeasuredZoom = 1;
      this.schedulePanSave(board, space, cx);
      cx.notify();
      return;
    }
    this.setBoardZoom(board, space, 1, null, cx);
  }

  visibleCardsFor(board) {
    return (board?.cards ?? [])
      .filter((c) => Boolean(c.archived) === this.viewArchived)
      .filter((c) => (this.filterType === "all" ? true : c.type === this.filterType))
      .filter((c) => (this.viewArchived || !this.hideDone ? true : c.status !== "done"))
      .sort((a, b) => (a.z ?? 0) - (b.z ?? 0));
  }

  focusCard(card, board, space, cx) {
    if (!card || !board || !space) return;
    this.selectedIds = new Set([card.id]);
    const zoom = Math.max(1, this.boardZoom(board));
    const stageW = Math.max(240, this.stageSize.width || this.size.width || 368);
    const stageH = Math.max(240, this.stageSize.height || (this.size.height - 100) || 480);
    const worldH = this.cardWorldHeight(card, getBoardGraphIndex(board));
    board.zoom = zoom;
    board.pan.x = Math.round(stageW / 2 - (card.x + CARD_WIDTH / 2) * zoom);
    board.pan.y = Math.round(stageH / 2 - (card.y + worldH / 2) * zoom);
    this.cardScreenHeights.clear();
    this.lastMeasuredZoom = zoom;
    this.schedulePanSave(board, space, cx);
    cx.notify();
  }

  toggleImpactFocus(cx) {
    this.impactFocus = !this.impactFocus;
    this.handle?.focus();
    cx.notify();
  }

  initSearchInput() {
    this.searchInput = InputState.new({ placeholder: "Buscar card..." });
    this.searchInput.on("change", (_e, cx) => {
      if (!this.searchOpen) return;
      const value = this.searchInput.value();
      if (value === this.searchQuery) return;
      this.searchQuery = value;
      this.searchIndex = 0;
      this.stepSearch(0, cx);
    });
    this.searchInput.on("submit", (_e, cx) => this.commitSearch(cx));
  }

  searchResults() {
    const space = spaces().find((s) => s.id === this.spaceId);
    const board = space ? getCachedBoard(space) : null;
    const matches = searchCards(this.visibleCardsFor(board), this.searchQuery);
    // The board may change while the bar is open, so keep the index in range.
    const index = Math.max(0, Math.min(this.searchIndex, matches.length - 1));
    return { space, board, matches, index };
  }

  // Moves `delta` matches away from the current one (wrapping) and centers the camera on it.
  stepSearch(delta, cx) {
    const { space, board, matches, index } = this.searchResults();
    if (matches.length) {
      this.searchIndex = (index + delta + matches.length) % matches.length;
      this.focusCard(matches[this.searchIndex], board, space, cx);
    }
    cx.notify();
  }

  openSearch(cx) {
    if (!this.searchInput) return;
    this.searchOpen = true;
    this.searchQuery = "";
    this.searchIndex = 0;
    this.searchInput.set_value("");
    this.searchInput.focus();
    // The input is only mounted on the next frame, so focus it again once it exists.
    cx.timer.after(40, () => {
      if (this.alive && this.searchOpen) this.searchInput?.focus();
    });
    cx.notify();
  }

  resetSearch() {
    this.searchOpen = false;
    this.searchQuery = "";
    this.searchIndex = 0;
  }

  closeSearch(cx) {
    this.resetSearch();
    this.handle?.focus();
    cx.notify();
  }

  // Idempotent: Enter can arrive both as the input's submit and as a key down.
  commitSearch(cx) {
    if (!this.searchOpen) return;
    this.stepSearch(0, cx);
    this.closeSearch(cx);
  }

  // Keys not handled here keep propagating so the input can type them.
  onSearchKeyDown(e, cx) {
    const key = String(e.key ?? "").toLowerCase();
    const mod = Boolean(e.modifiers?.control || e.modifiers?.platform);
    if (key === "escape") this.closeSearch(cx);
    else if (key === "enter") this.commitSearch(cx);
    else if (key === "up" || key === "arrowup") this.stepSearch(-1, cx);
    else if (key === "down" || key === "arrowdown") this.stepSearch(1, cx);
    else if (mod && key === "f") this.searchInput?.focus();
    else return;
    cx.stop_propagation();
  }

  renderSearchBar(t, matches, index) {
    const button = (id, label, tooltipText, enabled, onClick) =>
      div()
        .id(id)
        .flex_none()
        .size(22)
        .flex()
        .items_center()
        .justify_center()
        .rounded(5)
        .text_size(12)
        .text_color(enabled ? t.muted : t.dim)
        .when(enabled, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)))
        .tooltip(tooltipText)
        .on_click((_e, cx) => {
          cx.stop_propagation();
          onClick(cx);
        })
        .child(label);
    const hasMatches = matches.length > 0;

    return div()
      .absolute()
      .top(10)
      .left(10)
      .right(10)
      .flex()
      .justify_center()
      .child(
        h_flex()
          .id("canvas-search-bar")
          .w_full()
          .max_w(340)
          .h(32)
          .pl(10)
          .pr(5)
          .gap(4)
          .items_center()
          .rounded(8)
          .border_1()
          .border_color(t.accent)
          .bg(withAlpha(t.popover, "f2"))
          .shadow_sm()
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_mouse_down("right", (_e, cx) => cx.stop_propagation())
          .on_mouse_down("middle", (_e, cx) => cx.stop_propagation())
          .child(svg("mods/canvas/search.svg").size(13).flex_none().text_color(t.dim))
          .child(Input.new(this.searchInput).flex_1().min_w(0).h_full().text_size(12).text_color(t.foreground))
          .child(
            div()
              .flex_none()
              .px(3)
              .text_size(10.5)
              .text_color(t.muted)
              .child(hasMatches ? `${index + 1}/${matches.length}` : "0"),
          )
          .child(button("canvas-search-prev", "↑", "Resultado anterior (↑)", hasMatches, (cx) => this.stepSearch(-1, cx)))
          .child(button("canvas-search-next", "↓", "Próximo resultado (↓)", hasMatches, (cx) => this.stepSearch(1, cx)))
          .child(button("canvas-search-close", "×", "Fechar busca (Esc)", true, (cx) => this.closeSearch(cx))),
      );
  }

  cardRect(card, board, graphIndex = null) {
    const cz = this.boardZoom(board);
    return {
      x: Math.round(board.pan.x + card.x * cz),
      y: Math.round(board.pan.y + card.y * cz),
      w: Math.round(CARD_WIDTH * cz),
      h: this.cardScreenHeight(card, cz, graphIndex),
    };
  }

  hitCardAtStage(stageX, stageY, visibleCards, board, excludeId) {
    for (let i = visibleCards.length - 1; i >= 0; i--) {
      const c = visibleCards[i];
      if (c.id === excludeId) continue;
      const r = this.cardRect(c, board);
      if (stageX >= r.x && stageX <= r.x + r.w && stageY >= r.y && stageY <= r.y + r.h) {
        return c;
      }
    }
    return null;
  }

  setBoardZoom(board, space, nextZoom, anchorStagePos, cx) {
    if (!board || !space) return;
    const oldZ = this.boardZoom(board);
    const newZ = clampZoom(nextZoom);
    if (Math.abs(newZ - oldZ) < 0.005) return;
    const ax = anchorStagePos?.x ?? (this.stageSize.width || 368) / 2;
    const ay = anchorStagePos?.y ?? (this.stageSize.height || 500) / 2;
    const wx = (ax - board.pan.x) / oldZ;
    const wy = (ay - board.pan.y) / oldZ;
    board.zoom = newZ;
    board.pan.x = Math.round(ax - wx * newZ);
    board.pan.y = Math.round(ay - wy * newZ);
    this.cardScreenHeights.clear();
    this.lastMeasuredZoom = newZ;
    this.schedulePanSave(board, space, cx);
    cx.notify();
  }

  fitBoardToView(board, space, cards, cx) {
    if (!board || !space) return;
    const list = cards?.length ? cards : board.cards;
    if (!list?.length) {
      board.zoom = 1;
      board.pan = { x: 0, y: 0 };
      this.cardScreenHeights.clear();
      this.schedulePanSave(board, space, cx);
      cx.notify();
      return;
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const c of list) {
      const h = this.cardWorldHeight(c);
      if (c.x < minX) minX = c.x;
      if (c.y < minY) minY = c.y;
      if (c.x + CARD_WIDTH > maxX) maxX = c.x + CARD_WIDTH;
      if (c.y + h > maxY) maxY = c.y + h;
    }
    const listIds = new Set(list.map((c) => c.id));
    if (loopEdges(board).some((e) => listIds.has(e.from) && listIds.has(e.to))) {
      minY -= 96;
    }
    // Room for frame titles and borders around framed cards.
    if (boardFrames(board).some((f) => f.cardIds?.some((id) => listIds.has(id)))) {
      minX -= 24;
      maxX += 24;
      minY -= 48;
      maxY += 22;
    }
    const contentW = Math.max(CARD_WIDTH, maxX - minX);
    const contentH = Math.max(120, maxY - minY);
    const stageW = Math.max(240, this.stageSize.width || this.size.width || 368);
    const stageH = Math.max(240, this.stageSize.height || (this.size.height - 100) || 480);
    const pad = 24;
    const fitZ = clampZoom(Math.min((stageW - pad * 2) / contentW, (stageH - pad * 2) / contentH, 1));
    board.zoom = fitZ;
    board.pan.x = Math.round((stageW - contentW * fitZ) / 2 - minX * fitZ);
    board.pan.y = Math.round((stageH - contentH * fitZ) / 2 - minY * fitZ);
    this.cardScreenHeights.clear();
    this.lastMeasuredZoom = fitZ;
    this.schedulePanSave(board, space, cx);
    cx.notify();
  }

  commitCardDrag(board, space, origPositions, cx) {
    if (!board || !space || !origPositions?.size) return;
    let changed = false;
    for (const [cid, orig] of origPositions.entries()) {
      const card = board.cards.find((c) => c.id === cid);
      if (!card) continue;
      const sx = snapGrid(card.x);
      const sy = snapGrid(card.y);
      if (sx !== orig.x || sy !== orig.y) changed = true;
    }
    if (changed) {
      const preDragCards = board.cards.map((c) => {
        const orig = origPositions.get(c.id);
        return orig ? { ...c, x: orig.x, y: orig.y } : c;
      });
      pushBoardHistory(board, preDragCards);
    }
    for (const cid of origPositions.keys()) {
      const card = board.cards.find((c) => c.id === cid);
      if (card) {
        card.x = snapGrid(card.x);
        card.y = snapGrid(card.y);
      }
    }
    cx.spawn(async () => {
      await saveBoard(board, space);
    });
  }

  runAutoFlow(space, board, visibleCards, cx) {
    if (!space || !board) return;
    const showArchived = Boolean(this.viewArchived);
    cx.spawn(async (cx) => {
      await autoArrangeBoard(
        space,
        this.stageSize.width || this.size.width || 368,
        this.cardWorldHeights,
        { archived: showArchived },
      );
      const pool = board.cards.filter((c) => Boolean(c.archived) === showArchived);
      this.fitBoardToView(board, space, visibleCards?.length ? visibleCards : pool, cx);
    });
  }

  computeEdgeGeometry(rectA, rectB, cz = 1) {
    const acx = rectA.x + rectA.w / 2;
    const acy = rectA.y + rectA.h / 2;
    const bcx = rectB.x + rectB.w / 2;
    const bcy = rectB.y + rectB.h / 2;
    const dx = bcx - acx;
    const dy = bcy - acy;
    const minBend = Math.max(16, 36 * cz);
    const maxBend = Math.max(48, 130 * cz);
    const tipPad = Math.max(1, 2 * cz);

    let x0, y0, x1, y1, c1x, c1y, c2x, c2y;
    if (Math.abs(dx) >= Math.abs(dy) * 0.75) {
      if (dx >= 0) {
        x0 = rectA.x + rectA.w;
        y0 = acy;
        x1 = rectB.x - tipPad;
        y1 = bcy;
        const bend = Math.max(minBend, Math.min(maxBend, Math.abs(x1 - x0) * 0.45));
        c1x = x0 + bend; c1y = y0;
        c2x = x1 - bend; c2y = y1;
      } else {
        x0 = rectA.x;
        y0 = acy;
        x1 = rectB.x + rectB.w + tipPad;
        y1 = bcy;
        const bend = Math.max(minBend, Math.min(maxBend, Math.abs(x1 - x0) * 0.45));
        c1x = x0 - bend; c1y = y0;
        c2x = x1 + bend; c2y = y1;
      }
    } else if (dy >= 0) {
      x0 = acx;
      y0 = rectA.y + rectA.h;
      x1 = bcx;
      y1 = rectB.y - tipPad;
      const bend = Math.max(minBend * 0.9, Math.min(maxBend * 0.9, Math.abs(y1 - y0) * 0.45));
      c1x = x0; c1y = y0 + bend;
      c2x = x1; c2y = y1 - bend;
    } else {
      x0 = acx;
      y0 = rectA.y;
      x1 = bcx;
      y1 = rectB.y + rectB.h + tipPad;
      const bend = Math.max(minBend * 0.9, Math.min(maxBend * 0.9, Math.abs(y1 - y0) * 0.45));
      c1x = x0; c1y = y0 - bend;
      c2x = x1; c2y = y1 + bend;
    }

    const ux = x1 - c2x;
    const uy = y1 - c2y;
    const ulen = Math.hypot(ux, uy) || Math.hypot(dx, dy) || 1;
    const nx = ux / ulen;
    const ny = uy / ulen;
    const headLen = Math.max(5.5, 9 * cz);
    const headHalf = Math.max(2.8, 4.5 * cz);
    const lx1 = x1 - nx * (headLen - Math.max(1, 2 * cz));
    const ly1 = y1 - ny * (headLen - Math.max(1, 2 * cz));
    const bx = x1 - nx * headLen;
    const by = y1 - ny * headLen;
    const px = -ny;
    const py = nx;
    const arrow = [
      [x1, y1],
      [bx + px * headHalf, by + py * headHalf],
      [bx - px * headHalf, by - py * headHalf],
    ];
    const midX = 0.125 * x0 + 0.375 * c1x + 0.375 * c2x + 0.125 * x1;
    const midY = 0.125 * y0 + 0.375 * c1y + 0.375 * c2y + 0.125 * y1;
    return { x0, y0, x1, y1, lx1, ly1, c1x, c1y, c2x, c2y, arrow, midX, midY };
  }

  paintBezierArrow(geom, color, strokeWidth, dashed = false, cz = 1) {
    if (typeof window?.paint_path !== "function") return [];
    const scaledStroke = Math.max(1.1, strokeWidth * Math.max(0.65, cz));
    const lineBuilder = PathBuilder.stroke(scaledStroke)
      .move_to(geom.x0, geom.y0)
      .cubic_bezier_to(geom.lx1, geom.ly1, geom.c1x, geom.c1y, geom.c2x, geom.c2y);
    if (dashed) lineBuilder.dash_array([Math.max(3, 6 * cz), Math.max(2, 4 * cz)]);
    const linePath = lineBuilder.build();
    const headPath = PathBuilder.fill().add_polygon(geom.arrow, true).build();
    const dotSize = Math.max(1.8, 3 * cz);
    const dotPath = PathBuilder.fill()
      .add_polygon(
        [
          [geom.x0, geom.y0 - dotSize],
          [geom.x0 + dotSize, geom.y0],
          [geom.x0, geom.y0 + dotSize],
          [geom.x0 - dotSize, geom.y0],
        ],
        true,
      )
      .build();
    return [
      window.paint_path(linePath, color).absolute().inset_0(),
      window.paint_path(headPath, color).absolute().inset_0(),
      window.paint_path(dotPath, color).absolute().inset_0(),
    ];
  }

  computeLoopEdgeGeometry(rectFrom, rectTo, cycleRects, cz = 1) {
    const tipPad = Math.max(1, 2 * cz);
    const x0 = rectFrom.x + rectFrom.w / 2;
    const y0 = rectFrom.y;
    const x1 = rectTo.x + rectTo.w / 2;
    const y1 = rectTo.y - tipPad;
    const tops = cycleRects?.length ? cycleRects.map((r) => r.y) : [rectFrom.y, rectTo.y];
    const minTop = Math.min(...tops);
    const spanX = Math.abs(x1 - x0);
    const archLift = Math.max(54, Math.min(148, 56 + spanX * 0.16)) * cz;
    const ctrlY = minTop - archLift;
    const c1x = x0 + (x1 - x0) * 0.14;
    const c1y = ctrlY;
    const c2x = x1 - (x1 - x0) * 0.14;
    const c2y = ctrlY;

    const ux = x1 - c2x;
    const uy = y1 - c2y;
    const ulen = Math.hypot(ux, uy) || 1;
    const nx = ux / ulen;
    const ny = uy / ulen;
    const headLen = Math.max(6, 9.5 * cz);
    const headHalf = Math.max(3, 4.8 * cz);
    const lx1 = x1 - nx * (headLen - Math.max(1, 2 * cz));
    const ly1 = y1 - ny * (headLen - Math.max(1, 2 * cz));
    const bx = x1 - nx * headLen;
    const by = y1 - ny * headLen;
    const px = -ny;
    const py = nx;
    const arrow = [
      [x1, y1],
      [bx + px * headHalf, by + py * headHalf],
      [bx - px * headHalf, by - py * headHalf],
    ];
    const [midX, midY] = evalCubic(x0, y0, c1x, c1y, c2x, c2y, x1, y1, 0.5);
    return { x0, y0, x1, y1, lx1, ly1, c1x, c1y, c2x, c2y, arrow, midX, midY };
  }

  paintGradientLoopArrow(geom, colorFrom, colorTo, strokeWidth, alphaHex = "eb", cz = 1, fillBuckets = null) {
    if (typeof window?.paint_path !== "function") return [];
    const scaledStroke = Math.max(1.3, strokeWidth * Math.max(0.7, cz));
    const headColor = withAlpha(colorTo, alphaHex);
    const startColor = withAlpha(colorFrom, alphaHex);
    const pad = Math.ceil(Math.max(10, 14 * cz) + scaledStroke);
    const minX = Math.floor(Math.min(geom.x0, geom.x1, geom.lx1, geom.c1x, geom.c2x) - pad);
    const minY = Math.floor(Math.min(geom.y0, geom.y1, geom.ly1, geom.c1y, geom.c2y) - pad);
    const maxX = Math.ceil(Math.max(geom.x0, geom.x1, geom.lx1, geom.c1x, geom.c2x) + pad);
    const maxY = Math.ceil(Math.max(geom.y0, geom.y1, geom.ly1, geom.c1y, geom.c2y) + pad);
    const boxW = Math.max(4, maxX - minX);
    const boxH = Math.max(4, maxY - minY);

    const dx = geom.x1 - geom.x0;
    const angle = Math.abs(dx) < 4
      ? (geom.y1 >= geom.y0 ? 180 : 0)
      : (dx >= 0 ? 90 : 270);
    const gradBg =
      typeof Background?.linear_gradient === "function"
        ? Background.linear_gradient(angle, startColor, headColor)
        : startColor;

    const dashOn = Math.max(3.5, 7 * cz);
    const dashOff = Math.max(2.5, 4.5 * cz);
    const linePath = PathBuilder.stroke(scaledStroke)
      .move_to(geom.x0 - minX, geom.y0 - minY)
      .cubic_bezier_to(
        geom.lx1 - minX,
        geom.ly1 - minY,
        geom.c1x - minX,
        geom.c1y - minY,
        geom.c2x - minX,
        geom.c2y - minY,
      )
      .dash_array([dashOn, dashOff])
      .build();

    const elements = [
      window.paint_path(linePath, gradBg).absolute().left(minX).top(minY).w(boxW).h(boxH),
    ];

    const dotSize = Math.max(2, 3.2 * cz);
    const dotPoly = [
      [geom.x0, geom.y0 - dotSize],
      [geom.x0 + dotSize, geom.y0],
      [geom.x0, geom.y0 + dotSize],
      [geom.x0 - dotSize, geom.y0],
    ];
    if (fillBuckets) {
      let headBuilder = fillBuckets.get(headColor);
      if (!headBuilder) { headBuilder = PathBuilder.fill(); fillBuckets.set(headColor, headBuilder); }
      headBuilder.add_polygon(geom.arrow, true);
      let startBuilder = fillBuckets.get(startColor);
      if (!startBuilder) { startBuilder = PathBuilder.fill(); fillBuckets.set(startColor, startBuilder); }
      startBuilder.add_polygon(dotPoly, true);
      return elements;
    }

    const headPath = PathBuilder.fill().add_polygon(geom.arrow, true).build();
    const dotPath = PathBuilder.fill().add_polygon(dotPoly, true).build();
    elements.push(
      window.paint_path(headPath, headColor).absolute().inset_0(),
      window.paint_path(dotPath, startColor).absolute().inset_0(),
    );
    return elements;
  }

  renderEdges(visibleCards, board, space, t, graphIndex, cardRectMap, stageW, stageH, isInteracting, impact = null) {
    const paintElements = [];
    const midButtons = [];
    const flowEdges = [];
    const pulses = [];
    const byId = new Map(visibleCards.map((c) => [c.id, c]));
    const edges = boardEdges(board);
    const cz = this.boardZoom(board);
    const canPaint = typeof window?.paint_path === "function";
    const cullPad = 140;
    const minVisX = -cullPad;
    const minVisY = -cullPad;
    const maxVisX = stageW + cullPad;
    const maxVisY = stageH + cullPad;

    // Batched native GPU paths grouped by (color, strokeWidth) and fill color.
    const strokeBuckets = new Map();
    const fillBuckets = new Map();
    const dotSize = Math.max(1.8, 3 * cz);

    for (let i = 0; i < edges.length; i++) {
      const edge = edges[i];
      const fromCard = byId.get(edge.from);
      const toCard = byId.get(edge.to);
      if (!fromCard || !toCard) continue;
      const rectFrom = cardRectMap.get(fromCard.id) ?? this.cardRect(fromCard, board, graphIndex);
      const rectTo = cardRectMap.get(toCard.id) ?? this.cardRect(toCard, board, graphIndex);
      const isHovered = this.hoveredEdgeId === edge.id;
      const isFocus = this.selectedIds.has(edge.from) || this.selectedIds.has(edge.to);
      const inChain = Boolean(
        impact && (isLoopEdge(edge) ? impact.loopEdgeIds : impact.edgeIds).has(edge.id),
      );
      const offChain = Boolean(impact) && !inChain;

      if (isLoopEdge(edge)) {
        const cycleCards = (graphIndex.loopNodesByEdgeId.get(edge.id) ?? []).filter((c) => byId.has(c.id));
        const cycleRects = (cycleCards.length ? cycleCards : [fromCard, toCard]).map(
          (c) => cardRectMap.get(c.id) ?? this.cardRect(c, board, graphIndex),
        );
        const geom = this.computeLoopEdgeGeometry(rectFrom, rectTo, cycleRects, cz);
        const lMinX = Math.min(geom.x0, geom.x1, geom.c1x, geom.c2x);
        const lMaxX = Math.max(geom.x0, geom.x1, geom.c1x, geom.c2x);
        const lMinY = Math.min(geom.y0, geom.y1, geom.c1y, geom.c2y);
        const lMaxY = Math.max(geom.y0, geom.y1, geom.c1y, geom.c2y);
        if (lMaxX < minVisX || lMinX > maxVisX || lMaxY < minVisY || lMinY > maxVisY) continue;

        const fromAccent = t[typeMeta(fromCard.type).colorKey] ?? t.ansi5 ?? t.accent;
        const toAccent = t[typeMeta(toCard.type).colorKey] ?? t.accent;
        const passed = Boolean(edge.passed || fromCard.status === "done");
        const cFrom = passed ? t.done : fromAccent;
        const cTo = passed ? t.done : toAccent;
        const alphaHex = isHovered ? "ff" : offChain ? "24" : inChain || isFocus ? "ff" : passed ? "b8" : "d8";
        const width = isHovered ? 2.5 : inChain ? 2.2 : isFocus ? 2.5 : 2.1;
        if (canPaint) {
          paintElements.push(...this.paintGradientLoopArrow(geom, cFrom, cTo, width, alphaHex, cz, fillBuckets));
          if (fromCard.status === "doing" && !passed && !offChain) {
            flowEdges.push({ geom, color: t.working, cz, isLoop: true });
          }
        }

        if (geom.midX >= -60 && geom.midX <= stageW + 60 && geom.midY >= -32 && geom.midY <= stageH + 32) {
          const iter = Math.max(1, Number(edge.iteration) || 1);
          const maxIter = Math.max(1, Number(edge.maxIterations) || 5);
          const midColor = lerpHexColor(cFrom, cTo, 0.5, "ff");
          const compactLoopPill = cz < 0.34;
          const pillLabel = compactLoopPill
            ? `↻`
            : `↻ ${iter}/${maxIter}${passed ? " ✓" : ""}`;
          const pillH = compactLoopPill ? 15 : Math.max(17, Math.round(21 * Math.max(0.75, cz)));
          const pillW = compactLoopPill
            ? 18
            : Math.max(42, Math.round((pillLabel.length * 6.4 + 12) * Math.max(0.7, cz)));
          const condTip = edge.until ? ` · Até: ${edge.until}` : " · Sem condição definida";

          midButtons.push(
            h_flex()
              .id(`edge-mid-${edge.id}`)
              .absolute()
              .left(Math.round(geom.midX - pillW / 2))
              .top(Math.round(geom.midY - pillH / 2))
              .h(pillH)
              .px(compactLoopPill ? 4 : 6)
              .items_center()
              .justify_center()
              .rounded(Math.round(pillH / 2))
              .border_1()
              .border_color(isHovered || isFocus ? midColor : withAlpha(midColor, "88"))
              .bg(withAlpha(t.popover, "f0"))
              .text_size(compactLoopPill ? 9 : Math.max(8, Math.round(10 * Math.max(0.75, cz) * 10) / 10))
              .font_semibold()
              .text_color(midColor)
              .shadow_sm()
              .cursor_pointer()
              .when(offChain && !isHovered, (el) => el.opacity(0.22))
              .tooltip(
                `Loop ${edge.loopId || "L-01"} (#${fromCard.code} ↺ #${toCard.code}) · Iteração ${iter}/${maxIter}${condTip} · Clique p/ configurar`,
              )
              .on_hover((hovered, cx) => {
                if (hovered) this.hoveredEdgeId = edge.id;
                else if (this.hoveredEdgeId === edge.id) this.hoveredEdgeId = null;
                cx.notify();
              })
              .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
              .on_click((_e, cx) => {
                cx.stop_propagation();
                this.openLoopEditor(space, edge);
              })
              .child(pillLabel),
          );
        }
        continue;
      }

      // Fast viewport bounding-box cull for normal edges before bezier math
      const eMinX = Math.min(rectFrom.x, rectTo.x);
      const eMaxX = Math.max(rectFrom.x + rectFrom.w, rectTo.x + rectTo.w);
      const eMinY = Math.min(rectFrom.y, rectTo.y);
      const eMaxY = Math.max(rectFrom.y + rectFrom.h, rectTo.y + rectTo.h);
      if (eMaxX < minVisX || eMinX > maxVisX || eMaxY < minVisY || eMinY > maxVisY) continue;

      const geom = this.computeEdgeGeometry(rectFrom, rectTo, cz);
      const satisfied = fromCard.status === "done";
      const fromDoing = fromCard.status === "doing";
      const emphasized = inChain || isFocus;
      const color = isHovered
        ? t.ansi1
        : offChain
          ? withAlpha(t.muted, "22")
          : satisfied
            ? withAlpha(t.done, emphasized ? "eb" : "96")
            : fromDoing
              ? withAlpha(t.working, emphasized ? "eb" : "8c")
              : emphasized
                ? t.accent
                : withAlpha(t.muted, "9e");
      const width = isHovered ? 2.2 : offChain ? 1.2 : emphasized ? 2.2 : fromDoing ? 1.9 : 1.7;
      if (canPaint) {
        if (fromDoing && !offChain) {
          flowEdges.push({ geom, color: t.working, cz, isLoop: false });
        }
        const pulse = offChain ? null : this.unlockPulses.get(edge.id);
        if (pulse) pulses.push({ ...pulse, geom, color: t.done, cz });
        const scaledStroke = Math.round(Math.max(1.1, width * Math.max(0.65, cz)) * 100) / 100;
        const sKey = `${color}|${scaledStroke}`;
        let sb = strokeBuckets.get(sKey);
        if (!sb) {
          sb = { color, builder: PathBuilder.stroke(scaledStroke) };
          strokeBuckets.set(sKey, sb);
        }
        sb.builder
          .move_to(geom.x0, geom.y0)
          .cubic_bezier_to(geom.lx1, geom.ly1, geom.c1x, geom.c1y, geom.c2x, geom.c2y);

        let fb = fillBuckets.get(color);
        if (!fb) {
          fb = PathBuilder.fill();
          fillBuckets.set(color, fb);
        }
        fb.add_polygon(geom.arrow, true);
        fb.add_polygon(
          [
            [geom.x0, geom.y0 - dotSize],
            [geom.x0 + dotSize, geom.y0],
            [geom.x0, geom.y0 + dotSize],
            [geom.x0 - dotSize, geom.y0],
          ],
          true,
        );
      }

      if (
        !isInteracting &&
        (cz >= 0.34 || isFocus || isHovered) &&
        geom.midX >= -24 &&
        geom.midX <= stageW + 24 &&
        geom.midY >= -24 &&
        geom.midY <= stageH + 24
      ) {
        midButtons.push(
          div()
            .id(`edge-mid-${edge.id}`)
            .absolute()
            .left(Math.round(geom.midX - 9))
            .top(Math.round(geom.midY - 9))
            .size(18)
            .flex()
            .items_center()
            .justify_center()
            .rounded(9)
            .cursor_pointer()
            .tooltip(`Remover conexão #${fromCard.code} → #${toCard.code}`)
            .on_hover((hovered, cx) => {
              if (hovered) this.hoveredEdgeId = edge.id;
              else if (this.hoveredEdgeId === edge.id) this.hoveredEdgeId = null;
              cx.notify();
            })
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => {
              cx.stop_propagation();
              this.hoveredEdgeId = null;
              cx.spawn(async (cx) => {
                await disconnectEdge(space, edge.id);
                if (board.autoFlow) {
                  await autoArrangeBoard(space, this.stageSize.width || 368, this.cardWorldHeights, {
                    archived: this.viewArchived,
                    recordHistory: false,
                  });
                }
                cx.notify();
              });
              cx.notify();
            })
            .when(isHovered, (el) =>
              el
                .bg(t.ansi1)
                .text_color(t.accent_foreground)
                .text_size(11)
                .font_semibold()
                .child("×"),
            )
            .when(!isHovered && isFocus, (el) =>
              el.child(div().size(6).rounded(3).bg(color)),
            ),
        );
      }
    }

    // Flush batched strokes and fills into minimal native GPU paint_path elements.
    if (canPaint) {
      for (const { color, builder } of strokeBuckets.values()) {
        paintElements.push(window.paint_path(builder.build(), color).absolute().inset_0());
      }
      for (const [color, builder] of fillBuckets.entries()) {
        paintElements.push(window.paint_path(builder.build(), color).absolute().inset_0());
      }
    }

    // Live dashed preview arrow while connecting (shows top-arc gradient preview when closing a loop!)
    const srcId = this.connectDrag?.moved ? this.connectDrag.fromId : this.connectFromId;
    if (srcId) {
      const fromCard = byId.get(srcId);
      if (fromCard) {
        const rectA = cardRectMap.get(fromCard.id) ?? this.cardRect(fromCard, board, graphIndex);
        const hoverCard =
          this.hoveredCardId && this.hoveredCardId !== srcId ? byId.get(this.hoveredCardId) : null;
        if (hoverCard && hasDepPath(board, hoverCard.id, fromCard.id)) {
          const rectB = cardRectMap.get(hoverCard.id) ?? this.cardRect(hoverCard, board, graphIndex);
          const geom = this.computeLoopEdgeGeometry(rectA, rectB, [rectA, rectB], cz);
          const fromAccent = t[typeMeta(fromCard.type).colorKey] ?? t.ansi5 ?? t.accent;
          const toAccent = t[typeMeta(hoverCard.type).colorKey] ?? t.accent;
          paintElements.push(...this.paintGradientLoopArrow(geom, fromAccent, toAccent, 2.2, "eb", cz));
        } else {
          let rectB = null;
          if (hoverCard) {
            rectB = cardRectMap.get(hoverCard.id) ?? this.cardRect(hoverCard, board, graphIndex);
          } else if (this.connectCursor) {
            rectB = { x: this.connectCursor.x - 1, y: this.connectCursor.y - 1, w: 2, h: 2 };
          }
          if (rectB) {
            const geom = this.computeEdgeGeometry(rectA, rectB, cz);
            paintElements.push(...this.paintBezierArrow(geom, t.accent, 2, true, cz));
          }
        }
      }
    }

    return { paintElements, midButtons, flowEdges, pulses };
  }

  finishConnect(space, board, fromId, toId, cx) {
    this.connectFromId = null;
    this.connectDrag = null;
    this.hoveredCardId = null;
    if (!space || !board || !fromId || !toId || fromId === toId) {
      cx.notify();
      return;
    }
    const fromCard = board.cards.find((c) => c.id === fromId);
    const toCard = board.cards.find((c) => c.id === toId);
    if (!fromCard || !toCard) {
      cx.notify();
      return;
    }
    const already = boardEdges(board).some((e) => e.from === fromId && e.to === toId);
    if (already) {
      notify({
        title: `Conexão já existe`,
        body: `#${fromCard.code} → #${toCard.code}`,
        level: "info",
        timeout: 1800,
      });
      cx.notify();
      return;
    }
    const willBeLoop = hasDepPath(board, toId, fromId);
    cx.spawn(async (cx) => {
      const edge = await connectCards(space, fromId, toId, willBeLoop ? { kind: "loop" } : {});
      if (board.autoFlow && !willBeLoop) {
        await autoFlowComponent(space, fromId, this.cardWorldHeights, { recordHistory: false });
      }
      if (willBeLoop && edge) {
        this.openLoopEditor(space, edge);
      }
      cx.notify();
    });
    notify({
      title: willBeLoop ? `Loop criado` : `Dependência conectada`,
      body: willBeLoop
        ? `#${fromCard.code} ↺ #${toCard.code} — defina a condição de saída`
        : `#${fromCard.code} → #${toCard.code}`,
      level: "info",
      timeout: 2200,
    });
    cx.notify();
  }

  // `info` is the live terminal entry for the card's agent, or undefined once it is gone.
  renderAgentPill(card, space, t, info, compact, sc, fs) {
    const stored = card.agent.terminal;
    const addr = space?.machine && !stored.includes("/") ? `${space.machine}/${stored}` : stored;
    const state = !info ? "offline" : info.status === "blocked" || info.status === "working" ? info.status : "live";
    const label = info?.label ?? addr;
    const style = {
      blocked: {
        bg: withAlpha(t.blocked, "28"),
        fg: t.blocked,
        text: `! ${compact ? addr : label}`,
        tip: `Agente precisando de você — clique para focar terminal ${addr}`,
      },
      working: {
        bg: withAlpha(t.working, "22"),
        fg: t.working,
        text: compact ? addr : label,
        tip: `Agente trabalhando — clique para focar terminal ${addr}`,
      },
      live: {
        bg: t.raised,
        fg: t.muted,
        text: compact ? addr : label,
        tip: `Terminal ${addr} conectado — clique para focar`,
      },
      offline: {
        bg: t.raised,
        fg: t.dim,
        text: `${addr} ×`,
        tip: `Terminal ${addr} encerrado — clique para desvincular`,
      },
    }[state];

    return h_flex()
      .id(`cc-agent-${card.id}`)
      .min_w(0)
      .px(sc(5, 3))
      .py(1)
      .gap(sc(4, 2))
      .items_center()
      .rounded(sc(4, 2))
      .bg(style.bg)
      .text_size(fs(9.5, 6.2))
      .font_medium()
      .text_color(style.fg)
      .cursor_pointer()
      .tooltip(style.tip)
      .when(state === "blocked", (el) =>
        el.border_1().border_color(t.blocked).loop("opacity", { from: 0.45, to: 1, period: 900 }),
      )
      .when(state === "working", (el) =>
        el.child(
          svg("mods/workspace-chrome/spinner.svg").size(sc(9, 7)).flex_none().text_color(t.working).spin(900),
        ),
      )
      .when(state === "live", (el) =>
        el.child(div().flex_none().size(sc(5, 3)).rounded(sc(3, 2)).bg(t.dim)),
      )
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        cx.stop_propagation();
        if (info) {
          focusAgentTerminal(addr, info.hasPane);
          return;
        }
        cx.spawn(async (cx) => {
          await unassignCardAgent(space, card.id);
          cx.notify();
        });
      })
      .child(div().min_w(0).truncate().child(style.text));
  }

  renderCard(card, board, space, t, drag, graphIndex, rect, search = null, impact = null, liveAgents = null) {
    const cz = this.boardZoom(board);
    const lod = cz < 0.38 ? "overview" : cz < 0.68 ? "compact" : "full";
    const sc = (v, min = 1) => Math.max(min, Math.round(v * cz));
    const fs = (v, min = 6) => Math.max(min, Math.round(v * cz * 10) / 10);

    const meta = typeMeta(card.type);
    const accent = t[meta.colorKey] ?? t.accent;
    const isSelected = this.selectedIds.has(card.id);
    const isMultiSelected = isSelected && this.selectedIds.size > 1;
    const isMoving = Boolean(this.cardDrag?.moved && this.cardDrag.origPositions?.has(card.id));
    const isRightDragging = drag.active && drag.cardId === card.id;
    const connectSrc = this.connectDrag?.moved ? this.connectDrag.fromId : this.connectFromId;
    const isConnectSrc = connectSrc === card.id;
    const isConnectTarget = Boolean(connectSrc && connectSrc !== card.id && this.hoveredCardId === card.id);
    const isDone = card.status === "done";
    const isDoing = card.status === "doing";
    const isSearchMatch = search?.activeId === card.id;
    const isSearchDimmed = Boolean(search && !search.matchIds.has(card.id));
    const isOffChain = Boolean(impact && !impact.allNodes.has(card.id));
    const isUpstream = Boolean(impact?.upstream.has(card.id));
    const chainBorder =
      !isDoing && (isUpstream || impact?.downstream.has(card.id))
        ? withAlpha(isUpstream && !isDone ? t.working : t.accent, "80")
        : null;
    const storedAddr = card.agent?.terminal ?? null;
    const agentAddr = storedAddr && space?.machine && !storedAddr.includes("/") ? `${space.machine}/${storedAddr}` : storedAddr;
    const agentInfo = agentAddr ? liveAgents?.get(agentAddr) : undefined;
    const isAgentBlocked = agentInfo?.status === "blocked";
    const checks = graphIndex.checklistByCardId.get(card.id) ?? null;
    const blockers = !isDone ? (graphIndex.blockersByCardId.get(card.id) ?? []) : [];
    const cardLoops = graphIndex.loopsByCardId.get(card.id) ?? [];
    const primaryLoop = cardLoops[0] ?? null;
    const bodyPreview = lod === "full" ? (graphIndex.bodyPreviewByCardId.get(card.id) ?? "") : "";

    const cardW = Math.max(26, rect?.w ?? Math.round(CARD_WIDTH * cz));
    const boundedH = lod !== "full" ? (rect?.h ?? this.cardScreenHeight(card, cz, graphIndex)) : null;
    const cardRadius = lod === "overview" ? Math.max(3, Math.round(8 * cz)) : Math.max(5, Math.round(10 * cz));
    const innerRadius = Math.max(2, cardRadius - 1);
    const accentH = lod === "overview" ? Math.max(3, Math.round(4 * cz)) : Math.max(2, Math.round(3 * cz));
    const pad = lod === "overview" ? Math.max(2, Math.round(6 * cz)) : sc(10, 5);
    const gap = lod === "overview" ? Math.max(1, Math.round(4 * cz)) : sc(6, 3);
    const screenX = rect?.x ?? Math.round(board.pan.x + card.x * cz);
    const screenY = rect?.y ?? Math.round(board.pan.y + card.y * cz);
    const statusColor = isDone ? t.done : isDoing ? t.working : t.dim;

    const cardShell = v_flex()
      .id(`cc-${card.id}`)
      .absolute()
      .left(screenX)
      .top(screenY)
      .w(cardW)
      .when(boundedH !== null, (el) => el.h(boundedH))
      .rounded(cardRadius)
      .bg(t.background)
      .border_1()
      .border_color(
        isConnectTarget || isConnectSrc || isRightDragging || isSelected || isMoving || isSearchMatch
          ? t.accent
          : chainBorder
            ? chainBorder
            : isDoing
              ? withAlpha(t.working, "99")
              : lod === "overview"
                ? withAlpha(accent, "55")
                : t.border,
      )
      .when(isRightDragging, (el) => el.border_dashed().opacity(0.6))
      .when(isDone && !isRightDragging && !isSearchMatch, (el) => el.opacity(0.64))
      .when(isSearchDimmed, (el) => el.opacity(0.24))
      .when(isOffChain && !isRightDragging, (el) => el.opacity(0.2))
      .when(isMoving, (el) => el.shadow_lg().cursor_grabbing())
      .when(Boolean(connectSrc && connectSrc !== card.id), (el) => el.cursor_pointer())
      .when(!isMoving && !connectSrc, (el) => el.shadow_sm().cursor_grab())
      .when(isSearchMatch, (el) => el.shadow_lg())
      .when(lod !== "full", (el) =>
        el.tooltip(`#${card.code} [${meta.short} · ${isDone ? "Done" : isDoing ? "Doing" : "Todo"}] ${card.title}`),
      )
      .overflow_hidden()
      .on_size_change((size, cx) => {
        if (lod !== "full") return;
        const appZoom = settings().zoom || 1;
        const h = Math.round(size.height / appZoom);
        const prev = this.cardScreenHeights.get(card.id);
        if (h > 14) {
          if (cz >= 0.78) {
            this.cardWorldHeights.set(card.id, Math.round(h / cz));
          }
          if (prev === undefined || Math.abs(h - prev) > 2) {
            this.cardScreenHeights.set(card.id, h);
            if (!this.panDrag?.moved && boardEdges(board).length > 0) cx.notify();
          }
        }
      })
      .on_hover((hovered, cx) => {
        if (!this.connectFromId && !this.connectDrag?.moved) return;
        if (hovered) this.hoveredCardId = card.id;
        else if (this.hoveredCardId === card.id) this.hoveredCardId = null;
        cx.notify();
      })
      .on_mouse_down("left", (e, cx) => {
        cx.stop_propagation();
        this.handle?.focus();
        if (this.connectFromId) {
          if (this.connectFromId === card.id) {
            this.connectFromId = null;
            cx.notify();
          } else {
            this.finishConnect(space, board, this.connectFromId, card.id, cx);
          }
          return;
        }
        if (e.modifiers?.shift) {
          if (this.selectedIds.has(card.id)) {
            this.selectedIds.delete(card.id);
          } else {
            this.selectedIds.add(card.id);
            card.z = maxZ(board) + 1;
          }
          this.cardDrag = null;
          cx.notify();
          return;
        }
        card.z = maxZ(board) + 1;
        if (e.click_count === 2) {
          this.selectedIds = new Set([card.id]);
          this.cardDrag = null;
          this.openEditCard(space, card);
          cx.notify();
          return;
        }
        const wasInMulti = this.selectedIds.size > 1 && this.selectedIds.has(card.id);
        if (!this.selectedIds.has(card.id)) {
          this.selectedIds = new Set([card.id]);
        }
        const origPositions = new Map();
        for (const id of this.selectedIds) {
          const item = board.cards.find((c) => c.id === id);
          if (item) origPositions.set(id, { x: item.x, y: item.y });
        }
        this.cardDrag = {
          cardId: card.id,
          startMouse: e.position,
          origPositions,
          collapseOnNoMove: wasInMulti,
          moved: false,
        };
        cx.notify();
      })
      .on_mouse_down("right", (e, cx) => {
        cx.stop_propagation();
        if (!this.selectedIds.has(card.id)) {
          this.selectedIds = new Set([card.id]);
        }
        const d = getDragState();
        d.pending = true;
        d.active = false;
        d.kind = "card";
        d.button = "right";
        d.cardId = card.id;
        d.code = card.code;
        d.title = card.title;
        d.type = card.type;
        d.spaceId = space.id;
        d.startPos = e.position;
        d.pos = e.position;
        d.targetPane = null;
        d.targetTerminal = null;
        d.targetLabel = "";
        d.paneBounds.clear();
        cx.notify();
      })
      .child(
        div()
          .absolute()
          .top(0)
          .left(0)
          .right(0)
          .h(Math.max(innerRadius + 2, accentH + 3))
          .rounded_t(innerRadius)
          .border_t(accentH)
          .border_color(accent),
      )
      // Native GPU animated energy flow passing across cards in 'doing' (zero JS re-render cost)
      .when(isDoing && !isRightDragging, (el) => {
        const sheenW = Math.max(24, Math.round(cardW * 0.56));
        const topBeamW = Math.max(18, Math.round(cardW * 0.44));
        return el
          .child(
            featheredGlowStrip(t.working, "1e", sheenW)
              .absolute()
              .top(0)
              .bottom(0)
              .left(-Math.round(sheenW * 0.7))
              .loop("left", {
                from: -Math.round(sheenW * 0.7),
                to: Math.round(cardW - sheenW * 0.3),
                period: 2400,
                easing: "ease-in-out",
              }),
          )
          .child(
            featheredGlowStrip(t.working, "f0", topBeamW, accentH)
              .absolute()
              .top(0)
              .left(-Math.round(topBeamW * 0.5))
              .loop("left", {
                from: -Math.round(topBeamW * 0.5),
                to: Math.round(cardW - topBeamW * 0.5),
                period: 2400,
                easing: "ease-in-out",
              }),
          )
          .child(
            div()
              .absolute()
              .inset_0()
              .rounded(innerRadius)
              .border_1()
              .border_color(t.working)
              .opacity(0.25)
              .loop("opacity", { from: 0.14, to: 0.85, period: 1800, easing: "ease-in-out" }),
          );
      });

    // Tier 3: Bird's-eye overview tile (10% - 37% zoom) — zero overlap, crisp macro map!
    if (lod === "overview") {
      const showTitle = boundedH >= 32 && cardW >= 44;
      if (isAgentBlocked) {
        cardShell.child(
          div()
            .absolute()
            .inset_0()
            .rounded(innerRadius)
            .border_2()
            .border_color(t.blocked)
            .loop("opacity", { from: 0.25, to: 1, period: 900 }),
        );
      }
      return cardShell.child(
        v_flex()
          .size_full()
          .min_h(0)
          .pt(pad + accentH)
          .pb(pad)
          .px(pad)
          .gap(gap)
          .overflow_hidden()
          .child(
            h_flex()
              .items_center()
              .gap(3)
              .child(
                div()
                  .flex_1()
                  .min_w(0)
                  .truncate()
                  .text_size(Math.max(7, Math.round(24 * cz * 10) / 10))
                  .font_semibold()
                  .text_color(accent)
                  .child(`#${card.code}`),
              )
              .child(
                div()
                  .flex_none()
                  .size(Math.max(4, Math.round(14 * cz)))
                  .rounded(4)
                  .bg(isAgentBlocked ? t.blocked : statusColor)
                  .when(isDoing || isAgentBlocked, (d) =>
                    d.loop("opacity", { from: 0.3, to: 1, period: isAgentBlocked ? 900 : 1100, easing: "ease-in-out" }),
                  ),
              ),
          )
          .when(showTitle, (el) =>
            el.child(
              div()
                .flex_1()
                .min_h(0)
                .w_full()
                .overflow_hidden()
                .text_size(Math.max(6.5, Math.round(22 * cz * 10) / 10))
                .text_color(withAlpha(t.foreground, "cc"))
                .whitespace_normal()
                .child(card.title),
            ),
          ),
      );
    }

    // Tier 2: Compact card (38% - 67% zoom) — header + title + key badges, bounded height!
    if (lod === "compact") {
      return cardShell.child(
        v_flex()
          .size_full()
          .min_h(0)
          .pt(pad + accentH)
          .pb(pad)
          .px(pad)
          .gap(gap)
          .overflow_hidden()
          .child(
            h_flex()
              .flex_none()
              .items_center()
              .gap(sc(5, 3))
              .when(isMultiSelected, (el) =>
                el.child(
                  div()
                    .flex_none()
                    .size(sc(14, 10))
                    .flex()
                    .items_center()
                    .justify_center()
                    .rounded(sc(4, 2))
                    .bg(t.accent)
                    .text_size(fs(9, 6.5))
                    .font_semibold()
                    .text_color(t.accent_foreground)
                    .child("✓"),
                ),
              )
              .child(
                div()
                  .flex_none()
                  .px(sc(5, 3))
                  .h(sc(16, 11))
                  .flex()
                  .items_center()
                  .rounded(sc(4, 2))
                  .bg(withAlpha(accent, "24"))
                  .text_size(fs(9.5, 6.5))
                  .font_semibold()
                  .text_color(accent)
                  .child(meta.short),
              )
              .child(
                div()
                  .flex_none()
                  .text_size(fs(11.5, 7.2))
                  .font_semibold()
                  .text_color(withAlpha(t.foreground, "dc"))
                  .child(`#${card.code}`),
              )
              .when(card.priority === "high", (el) =>
                el.child(div().flex_none().size(sc(6, 4)).rounded(sc(3, 2)).bg(t.ansi1)),
              )
              .child(div().flex_1())
              .child(
                div()
                  .flex_none()
                  .size(sc(8, 5))
                  .rounded(4)
                  .bg(statusColor)
                  .when(isDoing, (d) =>
                    d.loop("opacity", { from: 0.3, to: 1, period: 1100, easing: "ease-in-out" }),
                  ),
              ),
          )
          .child(
            div()
              .flex_1()
              .min_h(0)
              .w_full()
              .min_w(0)
              .overflow_hidden()
              .text_size(fs(12.5, 7.8))
              .font_semibold()
              .text_color(t.foreground)
              .whitespace_normal()
              .child(card.title),
          )
          .when(Boolean(checks || primaryLoop || card.images?.length || agentAddr), (el) =>
            el.child(
              h_flex()
                .flex_none()
                .items_center()
                .gap(sc(4, 2))
                .when(Boolean(agentAddr), (row) =>
                  row.child(this.renderAgentPill(card, space, t, agentInfo, true, sc, fs)),
                )
                .when(Boolean(checks), (row) =>
                  row.child(
                    div()
                      .px(sc(4, 2))
                      .py(1)
                      .rounded(sc(3, 2))
                      .bg(t.raised)
                      .text_size(fs(9.5, 6.5))
                      .text_color(checks.done === checks.total ? t.done : t.muted)
                      .child(`${checks.done}/${checks.total}`),
                  ),
                )
                .when(Boolean(card.images?.length), (row) =>
                  row.child(
                    div()
                      .px(sc(4, 2))
                      .py(1)
                      .rounded(sc(3, 2))
                      .bg(withAlpha(t.accent, "1c"))
                      .text_size(fs(9.5, 6.2))
                      .text_color(t.accent)
                      .child(`img ${card.images.length}`),
                  ),
                )
                .when(Boolean(primaryLoop), (row) => {
                  const lpColor = primaryLoop.passed ? t.done : (t.ansi5 ?? t.accent);
                  const lpLabel =
                    primaryLoop.role === "gate"
                      ? `↻ gate`
                      : `↻ ${primaryLoop.iteration}/${primaryLoop.maxIterations}`;
                  return row.child(
                    div()
                      .px(sc(4, 2))
                      .py(1)
                      .rounded(sc(3, 2))
                      .bg(withAlpha(lpColor, "22"))
                      .text_size(fs(9.5, 6.2))
                      .font_medium()
                      .text_color(lpColor)
                      .child(lpLabel),
                  );
                }),
            ),
          ),
      );
    }

    // Tier 1: Full detail card (>= 68% zoom)
    return cardShell.child(
      v_flex()
        .pt(pad + accentH)
        .pb(pad)
        .px(pad)
        .gap(gap)
        .child(
          h_flex()
            .items_center()
            .gap(sc(5, 3))
            .when(isMultiSelected, (el) =>
              el.child(
                div()
                  .flex_none()
                  .size(sc(15, 11))
                  .flex()
                  .items_center()
                  .justify_center()
                  .rounded(sc(4, 2))
                  .bg(t.accent)
                  .text_size(fs(9.5, 6.5))
                  .font_semibold()
                  .text_color(t.accent_foreground)
                  .child("✓"),
              ),
            )
            .child(
              div()
                .flex_none()
                .px(sc(5, 3))
                .h(sc(17, 11))
                .flex()
                .items_center()
                .rounded(sc(4, 2))
                .bg(withAlpha(accent, "24"))
                .text_size(fs(9.5, 6.5))
                .font_semibold()
                .text_color(accent)
                .child(meta.short),
            )
            .child(
              div()
                .flex_none()
                .text_size(fs(11.5, 7.2))
                .font_semibold()
                .text_color(withAlpha(t.foreground, "dc"))
                .child(`#${card.code}`),
            )
            .when(card.priority === "high", (el) =>
              el.child(
                div()
                  .flex_none()
                  .size(sc(6, 4))
                  .rounded(sc(3, 2))
                  .bg(t.ansi1)
                  .tooltip("Prioridade alta"),
              ),
            )
            .child(div().flex_1())
            .child(
              h_flex()
                .id(`cc-st-${card.id}`)
                .h(sc(18, 12))
                .px(sc(5, 3))
                .gap(sc(4, 2))
                .items_center()
                .rounded(sc(5, 3))
                .cursor_pointer()
                .bg(isDoing ? withAlpha(t.working, "22") : isDone ? withAlpha(t.done, "22") : t.raised)
                .hover((s) => s.bg(t.hover))
                .tooltip("Alternar status (Todo → Doing → Done)")
                .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
                .on_click((_e, cx) => {
                  cx.stop_propagation();
                  const next = nextStatus(card.status);
                  pushBoardHistory(board);
                  card.status = next;
                  cx.spawn(async () => {
                    await updateCard(space, card.id, { status: next }, { recordHistory: false });
                  });
                  cx.notify();
                })
                .child(
                  isDoing
                    ? svg("mods/workspace-chrome/spinner.svg")
                        .size(sc(10, 7))
                        .flex_none()
                        .text_color(t.working)
                        .spin(900)
                    : div()
                        .size(sc(6, 4))
                        .rounded(sc(3, 2))
                        .bg(statusColor),
                )
                .child(
                  div()
                    .text_size(fs(10, 6.5))
                    .text_color(isDone ? t.done : isDoing ? t.working : t.muted)
                    .child(isDone ? "Done" : isDoing ? "Doing" : "Todo"),
                ),
            ),
        )
        .child(
          div()
            .w_full()
            .min_w(0)
            .text_size(fs(12.5, 7.2))
            .font_semibold()
            .text_color(t.foreground)
            .whitespace_normal()
            .child(card.title),
        )
        .when(Boolean(bodyPreview), (el) =>
          el.child(
            div()
              .w_full()
              .min_w(0)
              .text_size(fs(11.3, 6.5))
              .text_color(t.muted)
              .whitespace_normal()
              .child(bodyPreview),
          ),
        )
        .when(Boolean(agentAddr), (el) =>
          el.child(h_flex().min_w(0).child(this.renderAgentPill(card, space, t, agentInfo, false, sc, fs))),
        )
        .child(
          h_flex()
            .pt(sc(2, 1))
            .items_center()
            .gap(sc(5, 3))
            .when(Boolean(checks), (el) =>
              el.child(
                div()
                  .px(sc(5, 3))
                  .py(1)
                  .rounded(sc(4, 2))
                  .bg(t.raised)
                  .text_size(fs(10, 6.5))
                  .text_color(checks.done === checks.total ? t.done : t.muted)
                  .child(`☑ ${checks.done}/${checks.total}`),
              ),
            )
            .when(Boolean(card.images?.length), (el) =>
              el.child(
                div()
                  .px(sc(5, 3))
                  .py(1)
                  .rounded(sc(4, 2))
                  .bg(withAlpha(t.accent, "1c"))
                  .text_size(fs(9.5, 6.2))
                  .text_color(t.accent)
                  .tooltip(
                    `${card.images.length} ${card.images.length === 1 ? "imagem anexada" : "imagens anexadas"}`,
                  )
                  .child(`img ${card.images.length}`),
              ),
            )
            .when(blockers.length > 0, (el) =>
              el.child(
                div()
                  .px(sc(5, 3))
                  .py(1)
                  .rounded(sc(4, 2))
                  .bg(withAlpha(t.blocked, "1f"))
                  .text_size(fs(9.5, 6.2))
                  .text_color(t.blocked)
                  .tooltip(`Aguardando: ${blockers.map((b) => `#${b.code}`).join(", ")}`)
                  .child(`← #${blockers[0].code}${blockers.length > 1 ? ` +${blockers.length - 1}` : ""}`),
              ),
            )
            .when(Boolean(primaryLoop), (el) => {
              const lpColor = primaryLoop.passed ? t.done : (t.ansi5 ?? t.accent);
              const lpLabel =
                primaryLoop.role === "gate"
                  ? `↻ gate`
                  : primaryLoop.role === "entry"
                    ? `↻ ${primaryLoop.iteration}/${primaryLoop.maxIterations}`
                    : `↻ ${primaryLoop.id}`;
              const lpTip =
                `Loop ${primaryLoop.id} (${primaryLoop.role}) · ${primaryLoop.nodes.map((c) => `#${c}`).join(" → ")} ↺ #${primaryLoop.entry}` +
                (primaryLoop.until ? ` · Até: ${primaryLoop.until}` : "");
              return el.child(
                div()
                  .id(`cc-loop-${card.id}`)
                  .px(sc(5, 3))
                  .py(1)
                  .rounded(sc(4, 2))
                  .bg(withAlpha(lpColor, "22"))
                  .text_size(fs(9.5, 6.2))
                  .font_medium()
                  .text_color(lpColor)
                  .cursor_pointer()
                  .tooltip(lpTip)
                  .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
                  .on_click((_e, cx) => {
                    cx.stop_propagation();
                    const edge = boardEdges(board).find((e) => e.id === primaryLoop.edgeId);
                    if (edge) this.openLoopEditor(space, edge);
                  })
                  .child(lpLabel),
              );
            })
            .child(div().flex_1())
            .child(
              div()
                .id(`cc-link-${card.id}`)
                .px(sc(5, 3))
                .py(1)
                .rounded(sc(4, 2))
                .text_size(fs(10, 6.5))
                .bg(isConnectSrc ? withAlpha(t.accent, "28") : t.background)
                .text_color(isConnectSrc ? t.accent : t.dim)
                .cursor_crosshair()
                .hover((s) => s.bg(t.hover).text_color(t.foreground))
                .tooltip("Arraste até outro card (ou clique) para conectar dependência")
                .on_mouse_down("left", (e, cx) => {
                  cx.stop_propagation();
                  this.selectedIds = new Set([card.id]);
                  this.connectDrag = {
                    fromId: card.id,
                    startMouse: e.position,
                    moved: false,
                  };
                  if (this.stageBounds) {
                    const z = settings().zoom || 1;
                    this.connectCursor = {
                      x: (e.position.x - this.stageBounds.x) / z,
                      y: (e.position.y - this.stageBounds.y) / z,
                    };
                  }
                  this.handle?.focus();
                  cx.notify();
                })
                .child("○→"),
            )
            .child(
              div()
                .id(`cc-ref-${card.id}`)
                .px(sc(5, 3))
                .py(1)
                .rounded(sc(4, 2))
                .text_size(fs(10, 6.5))
                .text_color(t.dim)
                .cursor_copy()
                .hover((s) => s.bg(t.hover).text_color(t.foreground))
                .tooltip("Clique para copiar referência · Arraste c/ botão direito para um terminal")
                .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
                .on_click((_e, cx) => {
                  cx.stop_propagation();
                  const ref = formatCardReference(board, card);
                  cx.write_to_clipboard(ref);
                  cx.spawn(async () => {
                    await syncCardMarkdown(board, card, space).catch(() => {});
                  });
                  notify({
                    title: `Referência #${card.code} copiada`,
                    body: card.title,
                    level: "info",
                    timeout: 1800,
                  });
                })
                .child("↗ ref"),
            ),
        ),
    );
  }

  // Frame areas sit behind edges and cards. Only their title pills take the mouse, so
  // box-select and pan keep working over a frame's body.
  renderFrames(board, visibleCards, cardRectMap, t, stageW, stageH, space, impact, search, graphIndex = null) {
    const cz = this.boardZoom(board);
    const byId = new Map(visibleCards.map((c) => [c.id, c]));
    const padX = Math.max(12, Math.round(24 * cz));
    const padTop = Math.max(28, Math.round(44 * cz));
    const padBottom = Math.max(12, Math.round(22 * cz));
    const radius = Math.max(6, Math.round(12 * cz));
    const fontSize = Math.max(10.5, Math.min(13, Math.round(12.5 * Math.max(0.85, cz) * 10) / 10));
    const pillH = Math.round(fontSize + 8);
    const compactLoopPill = cz < 0.34;
    const loopBadgeHalf = compactLoopPill ? 8 : Math.round(Math.max(17, 21 * Math.max(0.75, cz)) / 2);
    const loopTitleGap = Math.max(6, Math.round(10 * cz));
    const titleTopInset = Math.max(3, Math.round((padTop - pillH) / 2));
    const allLoopEdges = loopEdges(board);
    const cullPad = 140;
    const areas = [];
    const titles = [];

    for (const frame of boardFrames(board)) {
      const members = (frame.cardIds ?? []).map((id) => byId.get(id)).filter(Boolean);
      if (!members.length) continue;
      const memberIds = new Set(members.map((c) => c.id));
      const rects = members.map((c) => cardRectMap.get(c.id) ?? this.cardRect(c, board, graphIndex));
      const x = Math.min(...rects.map((r) => r.x)) - padX;
      let y = Math.min(...rects.map((r) => r.y)) - padTop;
      for (const edge of allLoopEdges) {
        if (!memberIds.has(edge.from) || !memberIds.has(edge.to)) continue;
        const rectFrom = cardRectMap.get(edge.from) ?? this.cardRect(byId.get(edge.from), board, graphIndex);
        const rectTo = cardRectMap.get(edge.to) ?? this.cardRect(byId.get(edge.to), board, graphIndex);
        const cycleCards = (graphIndex?.loopNodesByEdgeId?.get(edge.id) ?? []).filter((c) => memberIds.has(c.id));
        const cycleRects = (cycleCards.length ? cycleCards : [byId.get(edge.from), byId.get(edge.to)]).map(
          (c) => cardRectMap.get(c.id) ?? this.cardRect(c, board, graphIndex),
        );
        const geom = this.computeLoopEdgeGeometry(rectFrom, rectTo, cycleRects, cz);
        const neededY = Math.round(geom.midY - loopBadgeHalf - loopTitleGap - pillH - titleTopInset);
        if (neededY < y) y = neededY;
      }
      const w = Math.max(...rects.map((r) => r.x + r.w)) + padX - x;
      const h = Math.max(...rects.map((r) => r.y + r.h)) + padBottom - y;
      if (x + w < -cullPad || x > stageW + cullPad || y + h < -cullPad || y > stageH + cullPad) continue;

      const color = t[frame.colorKey] ?? t.accent;
      const highlighted = search ? search.matchIds : impact?.allNodes;
      const dimmed = Boolean(highlighted && !members.some((c) => highlighted.has(c.id)));

      areas.push(
        div()
          .absolute()
          .left(x)
          .top(y)
          .w(w)
          .h(h)
          .rounded(radius)
          .bg(withAlpha(color, "12"))
          .border_1()
          .border_color(withAlpha(color, "55"))
          .when(dimmed, (el) => el.opacity(0.22)),
      );
      titles.push(
        h_flex()
          .id(`frame-title-${frame.id}`)
          .absolute()
          .left(x + 6)
          .top(y + Math.max(2, Math.round((padTop - pillH) / 2)))
          // May overflow a tiny frame so the name stays readable when zoomed out.
          .max_w(Math.max(160, w - 12))
          .h(pillH)
          .px(7)
          .gap(5)
          .items_center()
          .rounded(6)
          .bg(withAlpha(t.background, "e0"))
          .border_1()
          .border_color(withAlpha(color, "88"))
          .text_size(fontSize)
          .font_semibold()
          .text_color(color)
          .cursor_grab()
          .when(dimmed, (el) => el.opacity(0.22))
          .tooltip("Arraste para mover o grupo · Duplo clique para editar")
          .on_mouse_down("left", (e, cx) => {
            cx.stop_propagation();
            this.handle?.focus();
            if (this.connectFromId) {
              this.connectFromId = null;
              this.hoveredCardId = null;
              cx.notify();
              return;
            }
            if (e.click_count === 2) {
              this.cardDrag = null;
              this.openFrameEditor(space, frame);
              cx.notify();
              return;
            }
            // Members hidden by filters move too, so the block stays together.
            const memberIds = new Set(frame.cardIds);
            const origPositions = new Map(
              board.cards.filter((c) => memberIds.has(c.id)).map((c) => [c.id, { x: c.x, y: c.y }]),
            );
            this.selectedIds = new Set(members.map((c) => c.id));
            this.cardDrag = {
              cardId: members[0].id,
              startMouse: e.position,
              origPositions,
              collapseOnNoMove: false,
              moved: false,
            };
            cx.notify();
          })
          .child(div().min_w(0).truncate().child(frame.title || "Grupo"))
          .child(div().flex_none().text_color(t.muted).child(`· ${members.length}`))
          .child(
            div()
              .id(`frame-edit-${frame.id}`)
              .flex_none()
              .px(2)
              .rounded(4)
              .text_color(t.muted)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .tooltip("Editar grupo")
              .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
              .on_click((_e, cx) => {
                cx.stop_propagation();
                this.openFrameEditor(space, frame);
              })
              .child("✎"),
          ),
      );
    }
    return [...areas, ...titles];
  }

  renderGrid(board, t) {
    const cz = this.boardZoom(board);
    const worldStep = cz < 0.28 ? GRID_STEP * 4 : cz < 0.58 ? GRID_STEP * 2 : GRID_STEP;
    const step = Math.max(28, worldStep * cz);
    const w = Math.max(300, this.stageSize.width || this.size.width || 368);
    const h = Math.max(300, this.stageSize.height || this.size.height || 600);
    const offX = ((board.pan.x % step) + step) % step;
    const offY = ((board.pan.y % step) + step) % step;
    const gridColor = withAlpha(t.border, cz < 0.45 ? "0c" : "12");
    if (typeof window?.paint_path === "function") {
      const pb = PathBuilder.stroke(1);
      let hasLine = false;
      for (let x = offX; x < w; x += step) {
        const rx = Math.round(x) + 0.5;
        pb.move_to(rx, 0).line_to(rx, h);
        hasLine = true;
      }
      for (let y = offY; y < h; y += step) {
        const ry = Math.round(y) + 0.5;
        pb.move_to(0, ry).line_to(w, ry);
        hasLine = true;
      }
      return hasLine ? [window.paint_path(pb.build(), gridColor).absolute().inset_0()] : [];
    }
    const lines = [];
    for (let x = offX; x < w; x += step) {
      lines.push(div().absolute().left(Math.round(x)).top(0).w(1).h(h).bg(gridColor));
    }
    for (let y = offY; y < h; y += step) {
      lines.push(div().absolute().left(0).top(Math.round(y)).w(w).h(1).bg(gridColor));
    }
    return lines;
  }

  render(cx) {
    const p = props() ?? {};
    if (this.role === "editor") return renderEditor(this, p);
    if (this.role === "menu") return renderMenu(this, p);
    if (this.role === "loop") return renderLoopEditor(this, p);
    if (this.role === "templates") return renderTemplates(this, p);
    if (this.role === "skills") return renderSkills(this, p);
    if (this.role === "frame") return renderFrameEditor(this, p);

    // Subscribe to shared rev so edits from editor/menu overlays refresh immediately.
    void currentCanvasRev();

    const t = theme();
    if (!this.isFullscreen && Boolean(getFullscreenOverlayId())) {
      if (this.flowState) {
        this.flowState.active = false;
        this.flowState.edges = [];
        this.flowState.pulses = [];
      }
      // The fullscreen instance animates transitions meanwhile; re-seed on restore to avoid replays.
      this.prevCardStatuses.clear();
      this.prevLoopPassed.clear();
      this.unlockPulses.clear();
      return v_flex()
        .id("canvas-root-paused")
        .size_full()
        .min_h(0)
        .rounded(10)
        .overflow_hidden()
        .bg(t.background)
        .border_1()
        .border_color(t.border)
        .items_center()
        .justify_center()
        .gap(8)
        .child(div().text_size(12).text_color(t.muted).child("Canvas aberto em tela cheia"))
        .child(
          div()
            .id("canvas-exit-fs-fallback")
            .px(10)
            .py(4)
            .rounded(6)
            .bg(t.raised)
            .text_size(11.5)
            .text_color(t.foreground)
            .cursor_pointer()
            .hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => this.toggleFullscreen(cx))
            .child("Restaurar no painel"),
        );
    }

    const space = this.resolveTargetSpace();
    if (space && space.id !== this.spaceId && !checking()) {
      this.switchSpace(space, cx);
    }

    const board = space ? getCachedBoard(space) : null;
    const allCards = board?.cards ?? [];
    const activeCards = allCards.filter((c) => !c.archived);
    const archivedCards = allCards.filter((c) => Boolean(c.archived));
    const baseCards = this.viewArchived ? archivedCards : activeCards;
    if (space && board && allCards.length > 0 && !this.mdWatch && !checking()) {
      this.startWatch(space, board, cx);
    }
    const visibleCards = this.visibleCardsFor(board);
    const visibleIdSet = new Set(visibleCards.map((c) => c.id));
    for (const id of [...this.selectedIds]) {
      if (!visibleIdSet.has(id)) this.selectedIds.delete(id);
    }
    const selectedList = [...this.selectedIds];
    const openCount = activeCards.filter((c) => c.status !== "done").length;
    const baseIdSet = new Set(baseCards.map((c) => c.id));
    const edgeCount = board
      ? boardEdges(board).filter((e) => baseIdSet.has(e.from) && baseIdSet.has(e.to)).length
      : 0;
    const drag = getDragState();
    const zoom = settings().zoom || 1;
    const cz = this.boardZoom(board);
    if (Math.abs(cz - this.lastMeasuredZoom) > 0.005) {
      this.cardScreenHeights.clear();
      this.lastMeasuredZoom = cz;
    }
    const activeConnectFromId = this.connectDrag?.moved ? this.connectDrag.fromId : this.connectFromId;
    const connectSrcCard = activeConnectFromId ? allCards.find((c) => c.id === activeConnectFromId) : null;
    const connectHoverCard =
      activeConnectFromId && this.hoveredCardId && this.hoveredCardId !== activeConnectFromId
        ? allCards.find((c) => c.id === this.hoveredCardId)
        : null;
    const graphIndex = getBoardGraphIndex(board);
    const stageW = Math.max(300, this.stageSize.width || this.size.width || 368);
    const stageH = Math.max(300, this.stageSize.height || this.size.height || 600);
    const isInteracting = Boolean(this.panDrag?.moved || this.cardDrag?.moved || this.selectBox?.moved);
    const cardRectMap = new Map();
    const mountedCards = [];
    const cardCullPad = 140;
    if (board) {
      for (let i = 0; i < visibleCards.length; i++) {
        const card = visibleCards[i];
        const rect = this.cardRect(card, board, graphIndex);
        cardRectMap.set(card.id, rect);
        const keepPinned =
          card.id === activeConnectFromId ||
          Boolean(this.cardDrag?.origPositions?.has(card.id)) ||
          (drag.active && drag.cardId === card.id);
        if (
          keepPinned ||
          (rect.x + rect.w >= -cardCullPad &&
            rect.x <= stageW + cardCullPad &&
            rect.y + rect.h >= -cardCullPad &&
            rect.y <= stageH + cardCullPad)
        ) {
          mountedCards.push(card);
        }
      }
    }
    if (board && this.transitionsReady && !checking()) {
      this.trackUnlockTransitions(board, graphIndex);
    }
    const searchMatches = this.searchOpen ? searchCards(visibleCards, this.searchQuery) : [];
    const searchIndex = Math.max(0, Math.min(this.searchIndex, searchMatches.length - 1));
    const search =
      this.searchOpen && this.searchQuery.trim()
        ? { matchIds: new Set(searchMatches.map((c) => c.id)), activeId: searchMatches[searchIndex]?.id ?? null }
        : null;

    // An active search query takes precedence over the impact chain highlight.
    const impact =
      board && !search && this.impactFocus && this.selectedIds.size > 0
        ? computeImpactChain(board, this.selectedIds)
        : null;
    // Queried once per frame, and only when some visible card is linked.
    const liveAgents =
      !checking() && visibleCards.some((c) => c.agent?.terminal) ? buildLiveAgentMap() : null;
    const edgesView =
      board && !checking()
        ? this.renderEdges(visibleCards, board, space, t, graphIndex, cardRectMap, stageW, stageH, isInteracting, impact)
        : { paintElements: [], midButtons: [], flowEdges: [], pulses: [] };
    if (this.flowState) {
      const prevActive = this.flowState.active;
      this.flowState.edges = edgesView.flowEdges ?? [];
      this.flowState.pulses = edgesView.pulses ?? [];
      this.flowState.active = this.flowState.edges.length > 0 || this.flowState.pulses.length > 0;
      this.flowState.paused = isInteracting;
      if ((this.flowState.active && !this.flowState.paused) || (prevActive && !this.flowState.active)) {
        if (this.flowState.wake) {
          const fn = this.flowState.wake;
          this.flowState.wake = null;
          fn();
        }
      }
    }

    const filterChip = (id, label, active, color, onClick) =>
      h_flex()
        .id(id)
        .h(22)
        .px(7)
        .items_center()
        .rounded(5)
        .cursor_pointer()
        .text_size(11)
        .bg(active ? (color ? withAlpha(color, "24") : t.selected) : t.background)
        .text_color(active ? (color || t.foreground) : t.muted)
        .hover((s) => s.bg(t.hover))
        .on_click(onClick)
        .child(label);

    const smallBtn = (id, label, tooltipText, onClick) =>
      h_flex()
        .id(id)
        .h(24)
        .px(7)
        .items_center()
        .rounded(6)
        .cursor_pointer()
        .text_size(11)
        .text_color(t.muted)
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip(tooltipText)
        .on_click(onClick)
        .child(label);

    return v_flex()
      .id(this.isFullscreen ? "canvas-root-fullscreen" : this.isDetached ? "canvas-root-detached" : "canvas-root")
      .size_full()
      .min_h(0)
      .when(!this.isFullscreen && !this.isDetached, (el) =>
        el
          .rounded(10)
          .border_1()
          .border_color(drag.active || Boolean(connectSrcCard) ? t.accent : t.border),
      )
      .when(this.isFullscreen, (el) =>
        el
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_mouse_down("right", (_e, cx) => cx.stop_propagation())
          .on_mouse_down("middle", (_e, cx) => cx.stop_propagation()),
      )
      .overflow_hidden()
      .bg(t.background)
      .text_color(t.foreground)
      .text_size(13)
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (this.searchOpen) {
          this.onSearchKeyDown(e, cx);
          return;
        }
        const key = String(e.key ?? "").toLowerCase();
        const mod = Boolean(e.modifiers?.control || e.modifiers?.platform);
        const alt = Boolean(e.modifiers?.alt);
        const wantsSearch = mod
          ? key === "f" && !alt && !e.modifiers?.shift
          : !alt && (e.key === "/" || e.key_char === "/");
        if (board && space && wantsSearch) {
          cx.stop_propagation();
          this.openSearch(cx);
        } else if (key === "escape" && this.selectBox) {
          this.selectedIds = new Set(this.selectBox.baseSelection);
          this.selectBox = null;
          cx.stop_propagation();
          this.flushInteractiveNotify(cx);
        } else if (key === "escape" && (this.connectFromId || this.connectDrag)) {
          this.connectFromId = null;
          this.connectDrag = null;
          this.hoveredCardId = null;
          cx.stop_propagation();
          cx.notify();
        } else if (key === "escape" && this.impactFocus && this.selectedIds.size > 0) {
          this.impactFocus = false;
          cx.stop_propagation();
          cx.notify();
        } else if (key === "i" && !mod && !alt && this.selectedIds.size > 0) {
          cx.stop_propagation();
          this.toggleImpactFocus(cx);
        } else if (key === "escape" && this.selectedIds.size > 0) {
          this.selectedIds.clear();
          cx.stop_propagation();
          cx.notify();
        } else if (key === "escape" && this.isFullscreen) {
          cx.stop_propagation();
          this.toggleFullscreen(cx);
        } else if (board && space && mod && key === "z" && !e.modifiers?.shift) {
          cx.stop_propagation();
          cx.spawn(async (cx) => {
            if (await undoBoard(space)) cx.notify();
          });
        } else if (board && space && mod && ((key === "z" && e.modifiers?.shift) || key === "y")) {
          cx.stop_propagation();
          cx.spawn(async (cx) => {
            if (await redoBoard(space)) cx.notify();
          });
        } else if (key === "a" && mod && visibleCards.length > 0) {
          this.selectedIds = new Set(visibleCards.map((c) => c.id));
          cx.stop_propagation();
          cx.notify();
        } else if (board && space && (e.key === "+" || e.key === "=")) {
          cx.stop_propagation();
          this.setBoardZoom(board, space, this.boardZoom(board) * 1.25, null, cx);
        } else if (board && space && e.key === "-") {
          cx.stop_propagation();
          this.setBoardZoom(board, space, this.boardZoom(board) / 1.25, null, cx);
        } else if (board && space && e.key === "0") {
          cx.stop_propagation();
          this.zoomToSelectionOrReset(board, space, cx);
        } else if (board && space && key === "f" && !mod) {
          cx.stop_propagation();
          this.fitBoardToView(board, space, visibleCards, cx);
        }
      })
      .on_size_change((size, cx) => {
        const w = Math.round(size.width / zoom);
        const h = Math.round(size.height / zoom);
        if (Math.abs(w - this.size.width) > 1 || Math.abs(h - this.size.height) > 1) {
          this.size = { width: w, height: h };
          cx.notify();
        }
      })
      .on_window_mouse_move((e, cx) => {
        if (e.bounds) this.panelBounds = e.bounds;
        const z = settings().zoom || 1;

        // 1. Drag from card (right button) or top-bar Skill button (left or right button) to terminal
        const d = getDragState();
        if (d.pending || d.active) {
          if (e.pressed_button !== d.button) {
            clearDragState();
            cx.notify();
            return;
          }
          d.pos = e.position;
          const dx = e.position.x - d.startPos.x;
          const dy = e.position.y - d.startPos.y;
          if (!d.active && Math.hypot(dx, dy) >= 6) {
            d.active = true;
            if (d.kind === "card") {
              const card = board?.cards.find((c) => c.id === d.cardId);
              if (board && card && space) {
                cx.spawn(async () => {
                  await syncCardMarkdown(board, card, space).catch(() => {});
                });
              }
            }
          }
          if (d.active) {
            const target = resolveTerminalPaneAt(e.position, this.panelBounds);
            d.targetPane = target?.pane ?? null;
            d.targetTerminal = target?.terminal ?? null;
            d.targetLabel = target?.label ?? "";
            cx.notify();
          }
          return;
        }

        // 1b. Drag-to-connect or click-to-connect live cursor tracking
        if ((this.connectDrag || this.connectFromId) && board) {
          if (this.stageBounds) {
            this.connectCursor = {
              x: (e.position.x - this.stageBounds.x) / z,
              y: (e.position.y - this.stageBounds.y) / z,
            };
          }
          if (this.connectDrag) {
            if (e.pressed_button !== "left") {
              this.connectDrag = null;
              this.hoveredCardId = null;
              cx.notify();
              return;
            }
            const dx = e.position.x - this.connectDrag.startMouse.x;
            const dy = e.position.y - this.connectDrag.startMouse.y;
            if (!this.connectDrag.moved && Math.hypot(dx, dy) >= 6) {
              this.connectDrag.moved = true;
            }
            if (this.connectDrag.moved && this.connectCursor) {
              const hit = this.hitCardAtStage(
                this.connectCursor.x,
                this.connectCursor.y,
                visibleCards,
                board,
                this.connectDrag.fromId,
              );
              this.hoveredCardId = hit?.id ?? null;
              this.requestInteractiveNotify(cx);
            }
            return;
          }
          if (this.connectFromId && this.connectCursor) {
            const hit = this.hitCardAtStage(
              this.connectCursor.x,
              this.connectCursor.y,
              visibleCards,
              board,
              this.connectFromId,
            );
            this.hoveredCardId = hit?.id ?? null;
            this.requestInteractiveNotify(cx);
          }
        }

        // 2. Left-button card reposition drag (single or multi-selected group)
        if (this.cardDrag && board) {
          if (e.pressed_button !== "left") {
            const origPositions = this.cardDrag.origPositions;
            const moved = this.cardDrag.moved;
            this.cardDrag = null;
            if (moved) this.commitCardDrag(board, space, origPositions, cx);
            this.flushInteractiveNotify(cx);
            return;
          }
          const boardZ = this.boardZoom(board);
          const dx = (e.position.x - this.cardDrag.startMouse.x) / (z * boardZ);
          const dy = (e.position.y - this.cardDrag.startMouse.y) / (z * boardZ);
          if (!this.cardDrag.moved && Math.hypot(dx * boardZ, dy * boardZ) >= 4) {
            this.cardDrag.moved = true;
          }
          if (this.cardDrag.moved) {
            let changed = false;
            for (const [id, orig] of this.cardDrag.origPositions.entries()) {
              const card = board.cards.find((c) => c.id === id);
              if (card) {
                const nx = Math.round(orig.x + dx);
                const ny = Math.round(orig.y + dy);
                if (nx !== card.x || ny !== card.y) {
                  card.x = nx;
                  card.y = ny;
                  changed = true;
                }
              }
            }
            if (changed) this.requestInteractiveNotify(cx);
          }
          return;
        }

        // 2b. Left-button box-select marquee on canvas background
        if (this.selectBox && board) {
          if (e.pressed_button !== "left") {
            this.selectBox = null;
            this.flushInteractiveNotify(cx);
            return;
          }
          const dx = (e.position.x - this.selectBox.startMouse.x) / z;
          const dy = (e.position.y - this.selectBox.startMouse.y) / z;
          if (!this.selectBox.moved && Math.hypot(dx, dy) >= 4) {
            this.selectBox.moved = true;
          }
          if (this.selectBox.moved) {
            const curX = this.selectBox.startStage.x + dx;
            const curY = this.selectBox.startStage.y + dy;
            this.selectBox.curStage = { x: curX, y: curY };
            const minX = Math.min(this.selectBox.startStage.x, curX);
            const maxX = Math.max(this.selectBox.startStage.x, curX);
            const minY = Math.min(this.selectBox.startStage.y, curY);
            const maxY = Math.max(this.selectBox.startStage.y, curY);
            const nextSel = new Set(this.selectBox.baseSelection);
            for (let i = 0; i < visibleCards.length; i++) {
              const c = visibleCards[i];
              const r = cardRectMap.get(c.id) ?? this.cardRect(c, board, graphIndex);
              if (r.x + r.w >= minX && r.x <= maxX && r.y + r.h >= minY && r.y <= maxY) {
                nextSel.add(c.id);
              }
            }
            this.selectedIds = nextSel;
            this.requestInteractiveNotify(cx);
          }
          return;
        }

        // 3. Canvas background pan drag (right or middle button)
        if (this.panDrag && board) {
          if (e.pressed_button !== this.panDrag.button) {
            if (this.panDrag.moved) this.schedulePanSave(board, space, cx);
            this.panDrag = null;
            this.flushInteractiveNotify(cx);
            return;
          }
          const dx = (e.position.x - this.panDrag.startMouse.x) / z;
          const dy = (e.position.y - this.panDrag.startMouse.y) / z;
          if (!this.panDrag.moved && Math.hypot(dx, dy) >= 3) {
            this.panDrag.moved = true;
          }
          if (this.panDrag.moved) {
            const nextX = Math.round(this.panDrag.origPanX + dx);
            const nextY = Math.round(this.panDrag.origPanY + dy);
            if (nextX !== board.pan.x || nextY !== board.pan.y) {
              board.pan.x = nextX;
              board.pan.y = nextY;
              this.requestInteractiveNotify(cx);
            }
          }
        }
      })
      .on_window_mouse_up("left", (e, cx) => {
        const d = getDragState();
        if ((d.pending || d.active) && d.kind === "skill" && d.button === "left") {
          const wasActive = d.active;
          const target = wasActive
            ? resolveTerminalPaneAt(e.position, this.panelBounds) ??
              (d.targetPane ? { pane: d.targetPane, terminal: d.targetTerminal, label: d.targetLabel } : null)
            : null;
          clearDragState();
          cx.notify();
          if (!wasActive) {
            this.openSkills(space, e.position);
          } else if (target) {
            pasteSkillReferenceToPane(space, target, cx);
          }
          return;
        }
        if (this.connectDrag && board) {
          const cd = this.connectDrag;
          this.connectDrag = null;
          if (!cd.moved) {
            // Short click on ○→ toggles click-to-connect mode
            this.connectFromId = this.connectFromId === cd.fromId ? null : cd.fromId;
            cx.notify();
            return;
          }
          let targetId = this.hoveredCardId;
          if (!targetId && this.stageBounds) {
            const z = settings().zoom || 1;
            const hit = this.hitCardAtStage(
              (e.position.x - this.stageBounds.x) / z,
              (e.position.y - this.stageBounds.y) / z,
              visibleCards,
              board,
              cd.fromId,
            );
            targetId = hit?.id ?? null;
          }
          if (targetId && targetId !== cd.fromId) {
            this.finishConnect(space, board, cd.fromId, targetId, cx);
          } else {
            this.hoveredCardId = null;
            cx.notify();
          }
          return;
        }
        if (this.cardDrag && board) {
          const moved = this.cardDrag.moved;
          const id = this.cardDrag.cardId;
          const origPositions = this.cardDrag.origPositions;
          const collapseOnNoMove = this.cardDrag.collapseOnNoMove;
          this.cardDrag = null;
          if (moved) {
            this.commitCardDrag(board, space, origPositions, cx);
          } else if (collapseOnNoMove) {
            this.selectedIds = new Set([id]);
          }
          this.flushInteractiveNotify(cx);
        }
        if (this.selectBox) {
          this.selectBox = null;
          this.flushInteractiveNotify(cx);
        }
      })
      .on_window_mouse_up("middle", (_e, cx) => {
        if (this.panDrag?.button === "middle" && board) {
          const moved = this.panDrag.moved;
          this.panDrag = null;
          if (moved) this.schedulePanSave(board, space, cx);
          this.flushInteractiveNotify(cx);
        }
      })
      .on_window_mouse_up("right", (e, cx) => {
        if (this.panDrag?.button === "right" && board) {
          const moved = this.panDrag.moved;
          this.panDrag = null;
          if (moved) this.schedulePanSave(board, space, cx);
          this.flushInteractiveNotify(cx);
          return;
        }
        const d = getDragState();
        if ((!d.pending && !d.active) || d.button !== "right") return;
        const wasActive = d.active;
        const kind = d.kind;
        const cardId = d.cardId;
        const dragSpaceId = d.spaceId;
        const target = wasActive
          ? resolveTerminalPaneAt(e.position, this.panelBounds) ??
            (d.targetPane ? { pane: d.targetPane, terminal: d.targetTerminal, label: d.targetLabel } : null)
          : null;
        clearDragState();
        cx.notify();

        if (kind === "skill") {
          if (!wasActive) {
            this.openSkills(space, e.position);
          } else if (target) {
            pasteSkillReferenceToPane(space, target, cx);
          }
          return;
        }

        if (!board || !space || dragSpaceId !== space.id) return;
        const card = board.cards.find((c) => c.id === cardId);
        if (!card) return;

        if (!wasActive) {
          // Short right-click without drag -> open card context menu.
          openOverlay({
            mod: "canvas",
            kind: "popup",
            width: 228,
            at: e.position,
            props: { role: "menu", spaceId: space.id, cardId: card.id, selectedIds: [...this.selectedIds] },
          });
          return;
        }

        if (target) {
          pasteCardReferenceToPane(space, board, card, target, cx);
        }
      })
      // Header bar (42px, matches Changes & Files)
      .child(
        h_flex()
          .h(42)
          .flex_none()
          .px(this.isDetached || this.isFullscreen ? 12 : 10)
          .gap(this.isDetached || this.isFullscreen ? 7 : 5)
          .items_center()
          .border_b(1)
          .border_color(t.border)
          .child(svg("mods/canvas/canvas.svg").size(14).flex_none().text_color(t.muted))
          .child(div().font_semibold().child("Canvas"))
          .when(Boolean(space?.name) && !this.isDetached, (el) =>
            el.child(
              div()
                .max_w(110)
                .truncate()
                .px(5)
                .py(1)
                .rounded(4)
                .border_1()
                .border_color(t.border)
                .text_size(10)
                .text_color(t.muted)
                .child(space.name),
            ),
          )
          .when(Boolean(space?.name) && this.isDetached, (el) =>
            el.child(
              h_flex()
                .id("canvas-space-follow")
                .h(22)
                .px(6)
                .gap(4)
                .flex_none()
                .items_center()
                .rounded(5)
                .border_1()
                .border_color(this.followMainSpace ? t.border : withAlpha(t.accent, "88"))
                .bg(this.followMainSpace ? t.raised : withAlpha(t.accent, "1c"))
                .text_size(10.5)
                .text_color(this.followMainSpace ? t.foreground : t.accent)
                .cursor_pointer()
                .hover((s) => s.bg(this.followMainSpace ? t.hover : withAlpha(t.accent, "28")))
                .tooltip(
                  this.followMainSpace
                    ? `Seguindo space ativo da janela principal (${space.name}) · Clique p/ fixar neste space`
                    : `Fixado em ${space.name} · Clique p/ voltar a seguir a janela principal`,
                )
                .on_click((_e, cx) => {
                  this.followMainSpace = !this.followMainSpace;
                  if (!this.followMainSpace && space?.id) {
                    this.syncedSpaceId = space.id;
                  } else if (this.followMainSpace) {
                    this.pollMainActiveSpace(cx);
                  }
                  cx.notify();
                })
                .child(
                  svg("mods/canvas/pin.svg")
                    .size(11)
                    .flex_none()
                    .text_color(this.followMainSpace ? t.dim : t.accent),
                )
                .child(div().max_w(160).truncate().child(space.name))
                .child(
                  div()
                    .flex_none()
                    .text_size(9.5)
                    .text_color(this.followMainSpace ? t.dim : t.accent)
                    .child(this.followMainSpace ? "· seguindo" : "· fixo"),
                ),
            ),
          )
          .when(openCount > 0, (el) =>
            el.child(div().text_size(11).text_color(t.dim).child(String(openCount))),
          )
          .child(div().flex_1())
          .when(this.isDetached, (el) =>
            el.child(
              smallBtn(
                "canvas-redock",
                svg("mods/canvas/dock.svg").size(13).flex_none().text_color(t.muted),
                "Reacoplar Canvas no painel da janela principal",
                (_e, cx) => {
                  cx.spawn(async () => {
                    await redockToMainWindow(getPrimaryAppHome());
                  });
                },
              ),
            ),
          )
          .when(!this.isDetached && !this.isFullscreen, (el) =>
            el.child(
              smallBtn(
                "canvas-popout",
                svg("mods/canvas/popout.svg")
                  .size(13)
                  .flex_none()
                  .text_color(this.popoutActive ? t.accent : t.muted),
                this.popoutActive
                  ? "Janela flutuante do Canvas aberta · Clique p/ focar"
                  : "Desacoplar em janela GPUI independente (multi-monitor)",
                (_e, cx) => {
                  this.launchDetachedWindow(cx);
                },
              ).when(this.popoutActive, (btn) => btn.bg(withAlpha(t.accent, "20"))),
            ),
          )
          .when(!this.isDetached, (el) =>
            el.child(
              smallBtn(
                "canvas-fullscreen",
                svg(this.isFullscreen ? "mods/canvas/compress.svg" : "mods/canvas/expand.svg")
                  .size(13)
                  .text_color(this.isFullscreen ? t.accent : t.muted),
                this.isFullscreen
                  ? "Sair da tela cheia (Esc)"
                  : "Expandir canvas em tela cheia",
                (_e, cx) => {
                  this.toggleFullscreen(cx);
                },
              ).when(this.isFullscreen, (el) => el.bg(withAlpha(t.accent, "20"))),
            ),
          )
          .child(
            smallBtn(
              "canvas-arrange",
              svg(edgeCount > 0 ? "mods/canvas/flow.svg" : "mods/canvas/arrange.svg")
                .size(13)
                .text_color(t.muted),
              edgeCount > 0
                ? "Auto-flow: organizar fluxos seguindo a direção das setas"
                : "Organizar cards em grade",
              (_e, cx) => {
                if (!space || !board) return;
                this.runAutoFlow(space, board, visibleCards, cx);
              },
            ),
          )
          .when(Boolean(board && (board.pan.x !== 0 || board.pan.y !== 0 || Math.abs(cz - 1) > 0.01)), (el) =>
            el.child(
              smallBtn("canvas-center", "◎", "Resetar visão (origem 0,0 e zoom 100%)", (_e, cx) => {
                if (!board || !space) return;
                board.pan = { x: 0, y: 0 };
                board.zoom = 1;
                this.cardScreenHeights.clear();
                this.lastMeasuredZoom = 1;
                this.schedulePanSave(board, space, cx);
                cx.notify();
              }),
            ),
          )
          .child(
            h_flex()
              .id("canvas-skill-drag")
              .h(25)
              .px(7)
              .gap(4)
              .flex_none()
              .items_center()
              .rounded(6)
              .border_1()
              .border_color(drag.active && drag.kind === "skill" ? t.accent : t.border)
              .bg(drag.active && drag.kind === "skill" ? withAlpha(t.accent, "24") : t.raised)
              .text_size(11)
              .font_medium()
              .text_color(drag.active && drag.kind === "skill" ? t.accent : t.foreground)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover))
              .tooltip("Skills do Canvas · Clique p/ escolher · Arraste para um terminal p/ colar a skill geral")
              .on_mouse_down("left", (e, cx) => {
                cx.stop_propagation();
                const d = getDragState();
                d.pending = true;
                d.active = false;
                d.kind = "skill";
                d.button = "left";
                d.cardId = null;
                d.code = "SKILL";
                d.title = "herdr-canvas";
                d.spaceId = space?.id ?? null;
                d.startPos = e.position;
                d.pos = e.position;
                d.targetPane = null;
                d.targetTerminal = null;
                d.targetLabel = "";
                d.paneBounds.clear();
                cx.notify();
              })
              .on_mouse_down("right", (e, cx) => {
                cx.stop_propagation();
                const d = getDragState();
                d.pending = true;
                d.active = false;
                d.kind = "skill";
                d.button = "right";
                d.cardId = null;
                d.code = "SKILL";
                d.title = "herdr-canvas";
                d.spaceId = space?.id ?? null;
                d.startPos = e.position;
                d.pos = e.position;
                d.targetPane = null;
                d.targetTerminal = null;
                d.targetLabel = "";
                d.paneBounds.clear();
                cx.notify();
              })
              .child(svg("mods/canvas/sparkle.svg").size(12).flex_none().text_color(drag.active && drag.kind === "skill" ? t.accent : t.ansi2))
              .child("Skill ▾"),
          )
          .child(
            h_flex()
              .id("canvas-templates-btn")
              .h(25)
              .px(7)
              .flex_none()
              .items_center()
              .rounded(6)
              .border_1()
              .border_color(t.border)
              .bg(t.raised)
              .text_size(11)
              .font_medium()
              .text_color(t.foreground)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover))
              .tooltip("Criar mini-fluxo pronto a partir de template")
              // Mouse down rather than click: only it carries the position that anchors the popup.
              .on_mouse_down("left", (e, cx) => {
                cx.stop_propagation();
                this.openTemplates(space, e.position);
              })
              .child("Fluxo ▾"),
          )
          .child(
            h_flex()
              .id("canvas-new")
              .flex_none()
              .h(25)
              .px(9)
              .gap(4)
              .items_center()
              .rounded(6)
              .bg(t.solid)
              .text_color(t.solid_foreground)
              .text_size(11.5)
              .font_medium()
              .cursor_pointer()
              .hover((s) => s.opacity(0.88))
              .on_click(() => this.openNewCard(space))
              .child("+ Card"),
          ),
      )
      // Live banner while right-dragging a card to a terminal
      .when(drag.active, (el) =>
        el.child(
          h_flex()
            .flex_none()
            .px(12)
            .py(7)
            .gap(6)
            .items_center()
            .bg(drag.targetPane ? withAlpha(t.accent, "24") : t.raised)
            .border_b(1)
            .border_color(drag.targetPane ? t.accent : t.border)
            .text_size(11.5)
            .text_color(drag.targetPane ? t.accent : t.foreground)
            .child(
              div()
                .flex_1()
                .truncate()
                .font_medium()
                .child(
                  drag.kind === "skill"
                    ? drag.targetPane
                      ? `Solte para colar skill herdr-canvas em ${drag.targetLabel}`
                      : "Arraste sobre um terminal ao lado para colar a skill herdr-canvas"
                    : drag.targetPane
                      ? `Solte para colar #${drag.code} em ${drag.targetLabel}`
                      : `Arraste #${drag.code} sobre um terminal ao lado para colar referência`,
                ),
            ),
        ),
      )
      // Live banner while connecting two cards
      .when(!drag.active && Boolean(connectSrcCard), (el) =>
        el.child(
          h_flex()
            .flex_none()
            .px(12)
            .py(7)
            .gap(8)
            .items_center()
            .bg(withAlpha(t.accent, "20"))
            .border_b(1)
            .border_color(t.accent)
            .text_size(11.5)
            .text_color(t.accent)
            .child(
              div()
                .flex_1()
                .truncate()
                .font_medium()
                .child(
                  connectHoverCard
                    ? hasDepPath(board, connectHoverCard.id, connectSrcCard.id)
                      ? `Solte ou clique para criar loop ↻ #${connectSrcCard.code} ↺ #${connectHoverCard.code}`
                      : `Solte ou clique para conectar #${connectSrcCard.code} → #${connectHoverCard.code}`
                    : `Conectando #${connectSrcCard.code} → clique ou solte em outro card`,
                ),
            )
            .child(
              div()
                .id("canvas-cancel-connect")
                .px(7)
                .py(2)
                .rounded(5)
                .bg(t.raised)
                .text_size(10.5)
                .text_color(t.foreground)
                .cursor_pointer()
                .on_click((_e, cx) => {
                  this.connectFromId = null;
                  this.connectDrag = null;
                  this.hoveredCardId = null;
                  cx.notify();
                })
                .child("Esc"),
            ),
        ),
      )
      // Filter bar
      .when(!drag.active && !connectSrcCard, (el) =>
        el.child(
          h_flex()
            .h(32)
            .flex_none()
            .px(10)
            .gap(4)
            .items_center()
            .border_b(1)
            .border_color(t.border)
            .child(
              filterChip("flt-all", "Todos", this.filterType === "all", null, (_e, cx) => {
                this.filterType = "all";
                cx.notify();
              }),
            )
            .children(
              CARD_TYPES.map((ct) =>
                filterChip(
                  `flt-${ct.key}`,
                  ct.label,
                  this.filterType === ct.key,
                  t[ct.colorKey] ?? t.accent,
                  (_e, cx) => {
                    this.filterType = ct.key;
                    cx.notify();
                  },
                ),
              ),
            )
            .child(div().flex_1())
            .when(Boolean(board && space), (el) =>
              el.child(
                filterChip(
                  "flt-search",
                  svg("mods/canvas/search.svg")
                    .size(12)
                    .text_color(this.searchOpen ? t.accent : t.muted),
                  this.searchOpen,
                  t.accent,
                  (_e, cx) => {
                    if (this.searchOpen) this.closeSearch(cx);
                    else this.openSearch(cx);
                  },
                )
                  .flex_none()
                  .tooltip("Buscar card (/ ou Ctrl+F)"),
              ),
            )
            .when(Boolean(board && space), (el) =>
              el.child(
                filterChip(
                  "flt-autoflow",
                  "Auto-flow",
                  Boolean(board.autoFlow),
                  t.accent,
                  (_e, cx) => {
                    board.autoFlow = !board.autoFlow;
                    if (board.autoFlow && boardEdges(board).length > 0) {
                      this.runAutoFlow(space, board, visibleCards, cx);
                    } else {
                      cx.spawn(async () => {
                        await saveBoard(board, space);
                      });
                    }
                    cx.notify();
                  },
                ).tooltip(
                  board.autoFlow
                    ? "Auto-flow ativo: conexões reorganizam o fluxo automaticamente"
                    : "Ativar Auto-flow automático ao conectar/desconectar cards",
                ),
              ),
            )
            .when(!this.viewArchived, (el) =>
              el.child(
                filterChip(
                  "flt-done",
                  this.hideDone ? "Ativos" : "c/ Done",
                  this.hideDone,
                  t.done,
                  (_e, cx) => {
                    this.hideDone = !this.hideDone;
                    cx.notify();
                  },
                ),
              ),
            )
            .child(
              filterChip(
                "flt-archived",
                archivedCards.length > 0 ? `Arquivados (${archivedCards.length})` : "Arquivados",
                this.viewArchived,
                t.ansi2,
                (_e, cx) => {
                  this.viewArchived = !this.viewArchived;
                  this.selectedIds.clear();
                  cx.notify();
                },
              ).tooltip(
                this.viewArchived
                  ? "Voltar aos cards ativos"
                  : "Ocultar cards ativos e visualizar apenas os arquivados",
              ),
            ),
        ),
      )
      // Spatial 2D canvas viewport
      .child(
        div()
          .id("canvas-stage")
          .relative()
          .flex_1()
          .min_h(0)
          .overflow_hidden()
          .bg(t.canvas)
          .when(Boolean(this.panDrag?.moved), (el) => el.cursor_grabbing())
          .when(Boolean(this.selectBox?.moved || connectSrcCard), (el) => el.cursor_crosshair())
          .on_size_change((size, cx) => {
            const w = Math.round(size.width / zoom);
            const h = Math.round(size.height / zoom);
            if (Math.abs(w - this.stageSize.width) > 1 || Math.abs(h - this.stageSize.height) > 1) {
              this.stageSize = { width: w, height: h };
              cx.notify();
            }
          })
          .on_window_mouse_move((e) => {
            if (e.bounds) this.stageBounds = e.bounds;
          })
          .on_mouse_down("left", (e, cx) => {
            if (this.connectFromId) {
              this.connectFromId = null;
              this.hoveredCardId = null;
              cx.notify();
              return;
            }
            const baseSelection = e.modifiers?.shift ? new Set(this.selectedIds) : new Set();
            if (!e.modifiers?.shift) {
              this.selectedIds.clear();
            }
            this.handle?.focus();
            if (!board || !space) return;
            const z = settings().zoom || 1;
            if (e.click_count === 2 && e.local_position && !this.viewArchived) {
              const boardZ = this.boardZoom(board);
              const x = Math.round((e.local_position.x / z - board.pan.x) / boardZ - CARD_WIDTH / 2);
              const y = Math.round((e.local_position.y / z - board.pan.y) / boardZ - 36);
              this.openNewCard(space, { x, y });
              cx.notify();
              return;
            }
            const startStage = e.local_position
              ? { x: e.local_position.x / z, y: e.local_position.y / z }
              : this.stageBounds
                ? { x: (e.position.x - this.stageBounds.x) / z, y: (e.position.y - this.stageBounds.y) / z }
                : { x: 0, y: 0 };
            this.selectBox = {
              startMouse: e.position,
              startStage,
              curStage: startStage,
              baseSelection,
              moved: false,
            };
            cx.notify();
          })
          .on_mouse_down("right", (e, cx) => {
            if (!board) return;
            cx.stop_propagation();
            this.handle?.focus();
            this.selectBox = null;
            this.panDrag = {
              button: "right",
              startMouse: e.position,
              origPanX: board.pan.x,
              origPanY: board.pan.y,
              moved: false,
            };
            cx.notify();
          })
          .on_mouse_down("middle", (e, cx) => {
            if (!board) return;
            cx.stop_propagation();
            this.selectBox = null;
            this.panDrag = {
              button: "middle",
              startMouse: e.position,
              origPanX: board.pan.x,
              origPanY: board.pan.y,
              moved: false,
            };
            cx.notify();
          })
          .on_scroll_wheel((e, cx) => {
            if (!board || !space) return;
            const z = settings().zoom || 1;
            if (e.modifiers?.control || e.modifiers?.platform) {
              const dy = (e.delta.y || 0) / z;
              if (Math.abs(dy) < 0.01) return;
              const step = Math.max(-0.22, Math.min(0.22, dy * 0.0028));
              const nextZoom = this.boardZoom(board) * Math.exp(step);
              const anchor = e.local_position
                ? { x: e.local_position.x / z, y: e.local_position.y / z }
                : null;
              this.setBoardZoom(board, space, nextZoom, anchor, cx);
              return;
            }
            let dx = (e.delta.x || 0) / z;
            let dy = (e.delta.y || 0) / z;
            if (e.modifiers?.shift && Math.abs(dx) < 0.01) {
              dx = dy;
              dy = 0;
            }
            const nextX = Math.round(board.pan.x + dx);
            const nextY = Math.round(board.pan.y + dy);
            if (nextX !== board.pan.x || nextY !== board.pan.y) {
              board.pan.x = nextX;
              board.pan.y = nextY;
              this.schedulePanSave(board, space, cx);
              this.requestInteractiveNotify(cx);
            }
          })
          .on_pinch((e, cx) => {
            if (!board || !space || !e.delta) return;
            const z = settings().zoom || 1;
            const nextZoom = this.boardZoom(board) * (1 + e.delta);
            const anchor = e.local_position
              ? { x: e.local_position.x / z, y: e.local_position.y / z }
              : null;
            this.setBoardZoom(board, space, nextZoom, anchor, cx);
          })
          // Subtle panning spatial grid
          .children(board ? this.renderGrid(board, t) : [])
          // Named frames behind everything else
          .children(
            board
              ? this.renderFrames(board, visibleCards, cardRectMap, t, stageW, stageH, space, impact, search, graphIndex)
              : [],
          )
          // Directed dependency curves (GPU paths)
          .children(edgesView.paintElements)
          // Animated 'doing' waves and one-shot unlock pulses on outgoing edges (isolated retained child view)
          .when(Boolean(this.flowLayer && this.flowState?.active && !isInteracting), (el) =>
            el.child(div().absolute().inset_0().child(this.flowLayer)),
          )
          // Cards layer (viewport-culled)
          .children(
            mountedCards.map((card) =>
              this.renderCard(card, board, space, t, drag, graphIndex, cardRectMap.get(card.id), search, impact, liveAgents),
            ),
          )
          // Clickable edge midpoint remove buttons
          .children(edgesView.midButtons)
          // Box-select marquee overlay (left-drag on canvas background)
          .when(Boolean(this.selectBox?.moved), (el) => {
            const sb = this.selectBox;
            const bx = Math.round(Math.min(sb.startStage.x, sb.curStage.x));
            const by = Math.round(Math.min(sb.startStage.y, sb.curStage.y));
            const bw = Math.max(2, Math.round(Math.abs(sb.curStage.x - sb.startStage.x)));
            const bh = Math.max(2, Math.round(Math.abs(sb.curStage.y - sb.startStage.y)));
            return el.child(
              div()
                .absolute()
                .left(bx)
                .top(by)
                .w(bw)
                .h(bh)
                .rounded(4)
                .border_1()
                .border_color(t.accent)
                .bg(withAlpha(t.accent, "22")),
            );
          })
          // Floating batch selection bar (box-select or Shift+click multi-select)
          .when(Boolean(board && space && selectedList.length > 0 && !drag.active && !connectSrcCard), (el) =>
            el.child(
              h_flex()
                .id("canvas-selection-bar")
                .absolute()
                .left(10)
                // In a narrow stage it sits above the zoom bar instead of beneath it.
                .bottom(stageW < 600 ? 44 : 10)
                .h(28)
                .px(8)
                .gap(6)
                .items_center()
                .rounded(7)
                .border_1()
                .border_color(t.accent)
                .bg(withAlpha(t.popover, "f2"))
                .shadow_sm()
                .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
                .on_mouse_down("right", (_e, cx) => cx.stop_propagation())
                .child(
                  div()
                    .text_size(11)
                    .font_semibold()
                    .text_color(t.accent)
                    .child(
                      stageW < 440
                        ? `${selectedList.length} ✓`
                        : selectedList.length === 1
                          ? "1 selecionado"
                          : `${selectedList.length} selecionados`,
                    ),
                )
                .child(div().w(1).h(12).bg(t.border))
                .child(
                  div()
                    .id("canvas-sel-impact")
                    .h(20)
                    .px(7)
                    .flex()
                    .items_center()
                    .rounded(5)
                    .text_size(11)
                    .font_medium()
                    .text_color(this.impactFocus ? t.accent : t.foreground)
                    .bg(this.impactFocus ? withAlpha(t.accent, "2e") : t.raised)
                    .cursor_pointer()
                    .hover((s) => s.bg(this.impactFocus ? withAlpha(t.accent, "40") : t.hover))
                    .tooltip("Destacar cadeia de impacto: upstream, downstream e loops (tecla I)")
                    .on_click((_e, cx) => {
                      cx.stop_propagation();
                      this.toggleImpactFocus(cx);
                    })
                    .child("Cadeia"),
                )
                .when(!this.viewArchived, (bar) =>
                  bar.child(
                    div()
                      .id("canvas-sel-group")
                      .h(20)
                      .px(7)
                      .flex()
                      .items_center()
                      .rounded(5)
                      .text_size(11)
                      .font_medium()
                      .text_color(t.foreground)
                      .bg(t.raised)
                      .cursor_pointer()
                      .hover((s) => s.bg(t.hover))
                      .tooltip("Agrupar cards selecionados em um Frame nomeado")
                      .on_click((_e, cx) => {
                        cx.stop_propagation();
                        const ids = [...this.selectedIds];
                        cx.spawn(async (cx) => {
                          const frame = await createFrame(space, ids);
                          this.openFrameEditor(space, frame);
                          cx.notify();
                        });
                      })
                      .child("Agrupar"),
                  ),
                )
                .child(
                  div()
                    .id("canvas-sel-archive")
                    .h(20)
                    .px(7)
                    .flex()
                    .items_center()
                    .rounded(5)
                    .text_size(11)
                    .font_medium()
                    .text_color(t.foreground)
                    .bg(t.raised)
                    .cursor_pointer()
                    .hover((s) => s.bg(t.hover))
                    .tooltip(
                      this.viewArchived
                        ? "Restaurar selecionados para o canvas principal"
                        : "Arquivar selecionados",
                    )
                    .on_click((_e, cx) => {
                      cx.stop_propagation();
                      const ids = [...this.selectedIds];
                      const nextArchived = !this.viewArchived;
                      this.selectedIds.clear();
                      cx.spawn(async (cx) => {
                        const count = await archiveCards(space, ids, nextArchived);
                        if (count > 0) {
                          notify({
                            title: nextArchived
                              ? count === 1 ? "1 card arquivado" : `${count} cards arquivados`
                              : count === 1 ? "1 card restaurado" : `${count} cards restaurados`,
                            body: space.name,
                            level: "info",
                            timeout: 1800,
                          });
                        }
                        cx.notify();
                      });
                      cx.notify();
                    })
                    .child(this.viewArchived ? "Restaurar" : "Arquivar"),
                )
                .child(
                  div()
                    .id("canvas-sel-delete")
                    .h(20)
                    .px(7)
                    .flex()
                    .items_center()
                    .rounded(5)
                    .text_size(11)
                    .font_medium()
                    .text_color(t.ansi1)
                    .bg(withAlpha(t.ansi1, "1c"))
                    .cursor_pointer()
                    .hover((s) => s.bg(withAlpha(t.ansi1, "2e")))
                    .tooltip("Remover permanentemente os cards selecionados")
                    .on_click((_e, cx) => {
                      cx.stop_propagation();
                      const ids = [...this.selectedIds];
                      this.selectedIds.clear();
                      cx.spawn(async (cx) => {
                        const count = await deleteCards(space, ids);
                        if (count > 0) {
                          notify({
                            title: count === 1 ? "1 card removido" : `${count} cards removidos`,
                            body: space.name,
                            level: "info",
                            timeout: 1800,
                          });
                        }
                        cx.notify();
                      });
                      cx.notify();
                    })
                    .child("Remover"),
                )
                .child(
                  div()
                    .id("canvas-sel-clear")
                    .w(18)
                    .h(18)
                    .flex()
                    .items_center()
                    .justify_center()
                    .rounded(4)
                    .text_size(11)
                    .text_color(t.dim)
                    .cursor_pointer()
                    .hover((s) => s.bg(t.hover).text_color(t.foreground))
                    .tooltip("Limpar seleção (Esc)")
                    .on_click((_e, cx) => {
                      cx.stop_propagation();
                      this.selectedIds.clear();
                      cx.notify();
                    })
                    .child("×"),
                ),
            ),
          )
          // Floating zoom & fit controls
          .when(Boolean(board && space && visibleCards.length > 0), (el) =>
            el.child(
              h_flex()
                .id("canvas-zoom-bar")
                .absolute()
                .right(10)
                .bottom(10)
                .h(26)
                .px(4)
                .gap(2)
                .items_center()
                .rounded(7)
                .border_1()
                .border_color(t.border)
                .bg(withAlpha(t.popover, "eb"))
                .shadow_sm()
                .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
                .on_mouse_down("right", (_e, cx) => cx.stop_propagation())
                .child(
                  div()
                    .id("canvas-zoom-out")
                    .w(22)
                    .h(20)
                    .flex()
                    .items_center()
                    .justify_center()
                    .rounded(5)
                    .text_size(13)
                    .text_color(cz <= MIN_ZOOM + 0.01 ? t.dim : t.muted)
                    .when(cz > MIN_ZOOM + 0.01, (b) => b.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)))
                    .tooltip("Reduzir zoom (- ou Ctrl+Scroll)")
                    .on_click((_e, cx) => {
                      cx.stop_propagation();
                      this.setBoardZoom(board, space, cz / 1.25, null, cx);
                    })
                    .child("−"),
                )
                .child(
                  div()
                    .id("canvas-zoom-reset")
                    .h(20)
                    .px(5)
                    .flex()
                    .items_center()
                    .justify_center()
                    .rounded(5)
                    .text_size(10.5)
                    .font_medium()
                    .text_color(Math.abs(cz - 1) > 0.01 ? t.foreground : t.muted)
                    .cursor_pointer()
                    .hover((s) => s.bg(t.hover).text_color(t.foreground))
                    .tooltip("Ir para 100% (foca card selecionado se houver · tecla 0)")
                    .on_click((_e, cx) => {
                      cx.stop_propagation();
                      this.zoomToSelectionOrReset(board, space, cx);
                    })
                    .child(`${Math.round(cz * 100)}%`),
                )
                .child(
                  div()
                    .id("canvas-zoom-in")
                    .w(22)
                    .h(20)
                    .flex()
                    .items_center()
                    .justify_center()
                    .rounded(5)
                    .text_size(13)
                    .text_color(cz >= MAX_ZOOM - 0.01 ? t.dim : t.muted)
                    .when(cz < MAX_ZOOM - 0.01, (b) => b.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)))
                    .tooltip("Aumentar zoom (+ ou Ctrl+Scroll)")
                    .on_click((_e, cx) => {
                      cx.stop_propagation();
                      this.setBoardZoom(board, space, cz * 1.25, null, cx);
                    })
                    .child("+"),
                )
                .child(div().w(1).h(12).mx(2).bg(t.border))
                .child(
                  div()
                    .id("canvas-zoom-fit")
                    .h(20)
                    .px(6)
                    .flex()
                    .items_center()
                    .justify_center()
                    .rounded(5)
                    .text_size(10.5)
                    .font_medium()
                    .text_color(t.muted)
                    .cursor_pointer()
                    .hover((s) => s.bg(t.hover).text_color(t.foreground))
                    .tooltip("Enquadrar todos os cards na tela (tecla F)")
                    .on_click((_e, cx) => {
                      cx.stop_propagation();
                      this.fitBoardToView(board, space, visibleCards, cx);
                    })
                    .child("Fit"),
                ),
            ),
          )
          // Empty state when space has no active cards (and not viewing archived)
          .when(Boolean(space && !this.viewArchived && activeCards.length === 0), (el) =>
            el.child(
              v_flex()
                .absolute()
                .inset_0()
                .items_center()
                .justify_center()
                .p(24)
                .gap(10)
                .child(svg("mods/canvas/canvas.svg").size(26).text_color(t.dim))
                .child(
                  div()
                    .text_size(13)
                    .font_medium()
                    .text_color(t.muted)
                    .child(
                      archivedCards.length > 0
                        ? `Nenhum card ativo em ${space.name}`
                        : `Canvas de ${space.name}`,
                    ),
                )
                .child(
                  div()
                    .max_w(250)
                    .text_center()
                    .text_size(11.5)
                    .text_color(t.dim)
                    .whitespace_normal()
                    .child(
                      "Duplo clique no canvas para criar um card. Arraste com o botão direito para um terminal para colar a referência.",
                    ),
                )
                .child(
                  h_flex()
                    .pt(6)
                    .gap(6)
                    .flex_wrap()
                    .justify_center()
                    .children(
                      CARD_TYPES.map((ct) => {
                        const color = t[ct.colorKey] ?? t.accent;
                        return h_flex()
                          .id(`empty-add-${ct.key}`)
                          .h(26)
                          .px(10)
                          .items_center()
                          .rounded(7)
                          .border_1()
                          .border_color(withAlpha(color, "55"))
                          .bg(withAlpha(color, "1c"))
                          .text_size(11.5)
                          .font_medium()
                          .text_color(color)
                          .cursor_pointer()
                          .hover((s) => s.bg(withAlpha(color, "2e")))
                          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
                          .on_click((_e, cx) => {
                            cx.stop_propagation();
                            this.openNewCard(space, { type: ct.key });
                          })
                          .child(`+ ${ct.label}`);
                      }),
                    ),
                )
                .when(archivedCards.length > 0, (box) =>
                  box.child(
                    div()
                      .id("empty-view-archived")
                      .mt(4)
                      .px(10)
                      .py(4)
                      .rounded(6)
                      .bg(t.raised)
                      .text_size(11.5)
                      .text_color(t.foreground)
                      .cursor_pointer()
                      .hover((s) => s.bg(t.hover))
                      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
                      .on_click((_e, cx) => {
                        cx.stop_propagation();
                        this.viewArchived = true;
                        this.selectedIds.clear();
                        cx.notify();
                      })
                      .child(`Ver arquivados (${archivedCards.length})`),
                  ),
                ),
            ),
          )
          // Empty archived state
          .when(Boolean(space && this.viewArchived && archivedCards.length === 0), (el) =>
            el.child(
              v_flex()
                .absolute()
                .inset_0()
                .items_center()
                .justify_center()
                .gap(6)
                .child(div().text_size(12).text_color(t.dim).child("Nenhum card arquivado"))
                .child(
                  div()
                    .id("canvas-back-active")
                    .px(10)
                    .py(4)
                    .rounded(6)
                    .bg(t.raised)
                    .text_size(11.5)
                    .text_color(t.foreground)
                    .cursor_pointer()
                    .hover((s) => s.bg(t.hover))
                    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
                    .on_click((_e, cx) => {
                      cx.stop_propagation();
                      this.viewArchived = false;
                      this.selectedIds.clear();
                      cx.notify();
                    })
                    .child("Voltar aos ativos"),
                ),
            ),
          )
          // Empty filter state
          .when(Boolean(space && baseCards.length > 0 && visibleCards.length === 0), (el) =>
            el.child(
              v_flex()
                .absolute()
                .inset_0()
                .items_center()
                .justify_center()
                .gap(6)
                .child(div().text_size(12).text_color(t.dim).child("Nenhum card com esse filtro"))
                .child(
                  div()
                    .id("canvas-clear-filter")
                    .px(10)
                    .py(4)
                    .rounded(6)
                    .bg(t.raised)
                    .text_size(11.5)
                    .text_color(t.foreground)
                    .cursor_pointer()
                    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
                    .on_click((_e, cx) => {
                      cx.stop_propagation();
                      this.filterType = "all";
                      this.hideDone = false;
                      cx.notify();
                    })
                    .child("Limpar filtros"),
                ),
            ),
          )
          // Floating search bar (last stage child so it stays above cards and empty states)
          .when(Boolean(this.searchOpen && this.searchInput), (el) =>
            el.child(this.renderSearchBar(t, searchMatches, searchIndex)),
          ),
      )
      // Subtle footer hint
      .child(
        h_flex()
          .h(26)
          .flex_none()
          .px(10)
          .gap(8)
          .items_center()
          .border_t(1)
          .border_color(t.border)
          .bg(t.background)
          .text_size(10.5)
          .text_color(t.dim)
          .child(
            div()
              .flex_1()
              .truncate()
              .child("Arraste esq. selecionar · Arraste dir. mover canvas · ○→ conectar · Ctrl+scroll zoom"),
          )
          .when(Boolean(board), (el) =>
            el.child(
              div()
                .flex_none()
                .child(
                  this.viewArchived
                    ? `${archivedCards.length} ${archivedCards.length === 1 ? "arquivado" : "arquivados"}`
                    : `${activeCards.length} ${activeCards.length === 1 ? "card" : "cards"}${edgeCount ? ` · ${edgeCount} ${edgeCount === 1 ? "dep" : "deps"}` : ""}${archivedCards.length ? ` · ${archivedCards.length} arq.` : ""}`,
                ),
            ),
          ),
      );
  }
}
