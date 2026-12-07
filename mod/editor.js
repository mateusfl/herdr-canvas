// Modal dialog for creating or editing a Canvas card.
import { div, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextareaState, Textarea } from "gpui-base";
import { spaces, closeOverlay, theme, settings, notify, pickFiles, exec, window as herdrWindow } from "herdr";
import {
  CARD_TYPES,
  CARD_STATUSES,
  CARD_PRIORITIES,
  withAlpha,
  getBoardById,
  createCard,
  updateCard,
  deleteCard,
  archiveCards,
  formatCardReference,
  syncCardMarkdown,
  pasteImageFromClipboard,
  attachImageFiles,
  ensureImagePreview,
  removeImageFiles,
  getPrimaryAppHome,
  isDetachedWindow,
} from "./store.js";

function nextImageNum(ed) {
  let maxNum = 0;
  for (const im of ed.images ?? []) {
    const n = Number(im?.num) || 0;
    if (n > maxNum) maxNum = n;
  }
  const text = ed.body ?? "";
  for (const m of text.matchAll(/\[imagem\s+(\d+)\]/gi)) {
    const n = Number(m[1]) || 0;
    if (n > maxNum) maxNum = n;
  }
  return maxNum + 1;
}

function cardImagePrefix(board, ed) {
  if (ed.code) return ed.code.toLowerCase();
  const nextNum = Math.max(1, Number(board?.nextNum) || 1);
  return `c-${String(nextNum).padStart(2, "0")}`;
}

function insertTokenAtCursor(view, tokenText) {
  const input = view.bodyInput;
  if (!input) return;
  const curVal = input.value() ?? "";
  const sel = input.selected_range?.();
  const pos = sel ? sel.start : curVal.length;
  const before = pos > 0 ? curVal[pos - 1] : "";
  const needsLeadSpace = before && !/\s/.test(before);
  const snippet = `${needsLeadSpace ? " " : ""}${tokenText}`;
  input.replace(snippet);
  view.ed.body = input.value();
}

function stripImageMention(text, num) {
  const re = new RegExp(`[ \\t]*\\[imagem\\s+${num}\\]`, "gi");
  return String(text ?? "").replace(re, "");
}

function cancelEditor(view, p, cx) {
  const unsaved = view.ed?.addedImages ?? [];
  if (unsaved.length) {
    view.ed.addedImages = [];
    cx.spawn(async () => {
      await removeImageFiles(unsaved, null, getBoardById(view.ed?.spaceId));
    });
  }
  closeOverlay(p.overlay);
}

async function prepareLocalAttachmentPreview(board, space, img) {
  if (!space.machine && isDetachedWindow()) {
    img._localPreviewPath = await ensureImagePreview(board, img);
  }
}

function pasteClipboardImage(view, p, cx) {
  const ed = view.ed;
  if (!ed || ed.imageBusy) return;
  const board = getBoardById(ed.spaceId);
  const space = spaces().find((s) => s.id === ed.spaceId) ?? spaces().find((s) => s.active);
  if (!board || !space) return;

  ed.imageBusy = true;
  ed.imageNotice = null;
  cx.notify();

  const num = nextImageNum(ed);
  const prefix = cardImagePrefix(board, ed);
  cx.spawn(async (cx) => {
    const res = await pasteImageFromClipboard(board, space, prefix, num);
    if (res?.ok && res.image) {
      await prepareLocalAttachmentPreview(board, space, res.image);
      ed.images.push(res.image);
      ed.addedImages.push(res.image);
      insertTokenAtCursor(view, `[imagem ${res.image.num}]`);
      ed.imageNotice = null;
      view.bodyInput?.focus();
    } else {
      ed.imageNotice = res?.error || "Nenhuma imagem na área de transferência.";
    }
    ed.imageBusy = false;
    cx.notify();
  });
}

function attachLocalImages(view, p, paths, cx) {
  const ed = view.ed;
  if (!ed || ed.imageBusy || !paths?.length) return;
  const board = getBoardById(ed.spaceId);
  const space = spaces().find((s) => s.id === ed.spaceId) ?? spaces().find((s) => s.active);
  if (!board || !space) return;

  ed.imageBusy = true;
  ed.imageNotice = null;
  cx.notify();

  const num = nextImageNum(ed);
  const prefix = cardImagePrefix(board, ed);
  cx.spawn(async (cx) => {
    const res = await attachImageFiles(board, space, prefix, num, paths);
    if (res?.images?.length) {
      const tags = [];
      for (const img of res.images) {
        await prepareLocalAttachmentPreview(board, space, img);
        ed.images.push(img);
        ed.addedImages.push(img);
        tags.push(`[imagem ${img.num}]`);
      }
      insertTokenAtCursor(view, tags.join(" "));
      ed.imageNotice = res.errors?.length ? res.errors[0] : null;
      view.bodyInput?.focus();
    } else {
      ed.imageNotice = res?.errors?.[0] || "Nenhuma imagem válida selecionada.";
    }
    ed.imageBusy = false;
    cx.notify();
  });
}

function removeAttachedImage(view, img, cx) {
  const ed = view.ed;
  if (!ed || !img) return;
  ed.images = ed.images.filter((it) => it !== img);
  const addedIdx = ed.addedImages.indexOf(img);
  if (addedIdx >= 0) {
    ed.addedImages.splice(addedIdx, 1);
    cx.spawn(async () => {
      await removeImageFiles([img], null, getBoardById(ed.spaceId));
    });
  } else {
    ed.removedImages.push(img);
  }
  if (view.bodyInput) {
    const nextVal = stripImageMention(view.bodyInput.value(), img.num);
    if (nextVal !== view.bodyInput.value()) {
      view.bodyInput.set_value(nextVal);
      ed.body = nextVal;
    }
  }
  cx.notify();
}

export function initEditor(view, p, cx) {
  const board = getBoardById(p.spaceId);
  const space = spaces().find((s) => s.id === p.spaceId);
  const existing = p.cardId ? board?.cards.find((c) => c.id === p.cardId) : null;
  const initialImages = Array.isArray(existing?.images)
    ? existing.images.map((im) => ({ ...im }))
    : [];

  view.ed = {
    isNew: !existing,
    spaceId: p.spaceId,
    cardId: existing?.id ?? null,
    originalCard: existing ? JSON.stringify([existing.type, existing.status, existing.priority, existing.title, existing.body, existing.images ?? []]) : null,
    code: existing?.code ?? null,
    type: existing?.type ?? p.initialType ?? "idea",
    status: existing?.status ?? "todo",
    priority: existing?.priority ?? "med",
    initialX: p.initialX,
    initialY: p.initialY,
    viewportWidth: p.viewportWidth ?? 360,
    title: existing?.title ?? "",
    body: existing?.body ?? "",
    images: initialImages,
    addedImages: [],
    removedImages: [],
    imageBusy: false,
    imageNotice: null,
    bodyBoxHeight: 0,
    focusField: "title",
  };

  view.titleInput = InputState.new({
    placeholder: "Título da ideia, feature ou fix...",
    value: view.ed.title,
  });
  view.bodyInput = TextareaState.new({
    placeholder: "Detalhes, contexto, links, checklist (- [ ] item)... Ctrl+V cola imagens",
    value: view.ed.body,
    rows: 4,
  });

  view.titleInput.on("change", (_e, cx) => {
    view.ed.title = view.titleInput.value();
    cx.notify();
  });
  view.titleInput.on("submit", (_e, cx) => saveEditor(view, p, cx));
  view.titleInput.on("focus", (_e, cx) => {
    view.ed.focusField = "title";
    cx.notify();
  });
  view.titleInput.on("blur", (_e, cx) => {
    if (view.ed.focusField === "title") view.ed.focusField = null;
    cx.notify();
  });

  view.bodyInput.on("change", (_e, cx) => {
    view.ed.body = view.bodyInput.value();
    cx.notify();
  });
  view.bodyInput.on("submit", (e, cx) => {
    if (e?.secondary) saveEditor(view, p, cx);
  });
  view.bodyInput.on("paste_other", (_e, cx) => {
    pasteClipboardImage(view, p, cx);
  });
  view.bodyInput.on("focus", (_e, cx) => {
    view.ed.focusField = "body";
    cx.notify();
  });
  view.bodyInput.on("blur", (_e, cx) => {
    if (view.ed.focusField === "body") view.ed.focusField = null;
    cx.notify();
  });

  // Ensure preview mirrors exist for any images attached via CLI or external sync.
  if (board && initialImages.length) {
    const useWindowPreview = Boolean(space?.machine || isDetachedWindow());
    cx.spawn(async (cx) => {
      let updated = false;
      for (const im of view.ed.images) {
        const before = useWindowPreview ? im._localPreviewPath : im.previewPath;
        const after = await ensureImagePreview(board, im);
        if (useWindowPreview && after) im._localPreviewPath = after;
        if (after && after !== before) updated = true;
      }
      if (updated) cx.notify();
    });
  }

  view.handle = cx.focus_handle();
  view.titleInput.focus();
  cx.timer.after(150, () => view.titleInput?.focus());
}

export function saveEditor(view, p, cx) {
  const ed = view.ed;
  const title = (view.titleInput?.value() ?? ed.title ?? "").trim();
  const body = (view.bodyInput?.value() ?? ed.body ?? "").trimEnd();
  if (!title) {
    view.titleInput?.focus();
    return;
  }
  const space = spaces().find((s) => s.id === ed.spaceId) ?? spaces().find((s) => s.active);
  if (!space) {
    closeOverlay(p.overlay);
    return;
  }
  if (space.machine && !ed.isNew) {
    const current = getBoardById(ed.spaceId)?.cards.find((c) => c.id === ed.cardId);
    const signature = current && JSON.stringify([current.type, current.status, current.priority, current.title, current.body, current.images ?? []]);
    if (signature !== ed.originalCard) {
      ed.imageNotice = "Este card foi alterado em outra sessão. Copie suas alterações e reabra o editor.";
      cx.notify();
      return;
    }
  }
  const images = (ed.images ?? []).map(({ _localPreviewPath, ...im }) => ({ ...im }));
  const removed = [...(ed.removedImages ?? [])];

  cx.spawn(async () => {
    if (ed.isNew) {
      await createCard(
        space,
        {
          type: ed.type,
          status: ed.status,
          priority: ed.priority,
          title,
          body,
          images,
          x: ed.initialX,
          y: ed.initialY,
        },
        ed.viewportWidth,
      );
    } else {
      await updateCard(space, ed.cardId, {
        type: ed.type,
        status: ed.status,
        priority: ed.priority,
        title,
        body,
        images,
      });
    }
    if (removed.length) {
      await removeImageFiles(removed, null, getBoardById(ed.spaceId));
    }
    ed.addedImages = [];
    ed.removedImages = [];
    closeOverlay(p.overlay);
  });
}

export function renderEditor(view, p) {
  const t = theme();
  const ed = view.ed;
  const canSave = Boolean((ed.title ?? "").trim());
  const space = spaces().find((s) => s.id === ed.spaceId);
  const previewPath = (im) => space?.machine || isDetachedWindow() ? im._localPreviewPath : im.previewPath;
  const board = getBoardById(ed.spaceId);
  const existing = ed.cardId ? board?.cards.find((c) => c.id === ed.cardId) : null;

  const pill = (id, label, active, accentColor, onClick) =>
    h_flex()
      .id(id)
      .h(26)
      .px(10)
      .items_center()
      .rounded(7)
      .border_1()
      .border_color(active ? accentColor : t.border)
      .bg(active ? withAlpha(accentColor, "24") : t.raised)
      .text_size(11.5)
      .font_medium()
      .text_color(active ? accentColor : t.muted)
      .cursor_pointer()
      .hover((s) => s.bg(active ? withAlpha(accentColor, "32") : t.hover))
      .on_click(onClick)
      .child(label);

  const miniBtn = (id, label, tooltipText, onClick) =>
    h_flex()
      .id(id)
      .h(21)
      .px(7)
      .items_center()
      .rounded(5)
      .border_1()
      .border_color(t.border)
      .bg(t.raised)
      .text_size(10.5)
      .text_color(t.muted)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(tooltipText)
      .on_click(onClick)
      .child(label);

  const btn = (id, label, style, onClick) => {
    const primary = style === "primary";
    const danger = style === "danger";
    return h_flex()
      .id(id)
      .h(32)
      .px(14)
      .items_center()
      .rounded(8)
      .border_1()
      .border_color(primary ? (canSave ? t.solid : t.border) : danger ? withAlpha(t.ansi1, "66") : t.input)
      .bg(primary ? (canSave ? t.solid : t.raised) : danger ? withAlpha(t.ansi1, "1a") : t.raised)
      .text_color(primary ? (canSave ? t.solid_foreground : t.dim) : danger ? t.ansi1 : t.foreground)
      .text_size(12.5)
      .font_medium()
      .when(!primary || canSave, (el) => el.cursor_pointer().hover((s) => s.opacity(0.88)))
      .on_click(onClick)
      .child(label);
  };

  return v_flex()
    .id("canvas-editor")
    .track_focus(view.handle)
    .on_drop((e, cx) => {
      if (e?.paths?.length) {
        attachLocalImages(view, p, e.paths, cx);
      }
    })
    .on_key_down((e, cx) => {
      if (e.key === "escape") {
        cancelEditor(view, p, cx);
        cx.stop_propagation();
      } else if (e.key === "enter" && (e.modifiers?.control || e.modifiers?.platform)) {
        cx.stop_propagation();
        saveEditor(view, p, cx);
      } else if (
        e.key === "v" &&
        e.modifiers?.shift &&
        (e.modifiers?.control || e.modifiers?.platform)
      ) {
        cx.stop_propagation();
        pasteClipboardImage(view, p, cx);
      }
    })
    .w_full()
    .h_full()
    .min_h(0)
    .p(18)
    .gap(12)
    .bg(t.popover)
    .text_color(t.foreground)
    .child(
      h_flex()
        .items_center()
        .gap(8)
        .child(
          div()
            .flex_1()
            .text_size(15)
            .font_semibold()
            .child(ed.isNew ? "Novo Card" : `Editar #${ed.code}`),
        )
        .when(Boolean(space?.name), (el) =>
          el.child(
            div()
              .px(7)
              .py(2)
              .rounded(5)
              .bg(t.raised)
              .text_size(11)
              .text_color(t.muted)
              .child(space.name),
          ),
        )
        .child(div().text_size(11).text_color(t.dim).child("Esc")),
    )
    .child(
      v_flex()
        .gap(6)
        .child(div().text_size(11).text_color(t.dim).child("Tipo"))
        .child(
          h_flex()
            .gap(6)
            .children(
              CARD_TYPES.map((ct) =>
                pill(`ed-type-${ct.key}`, ct.label, ed.type === ct.key, t[ct.colorKey] ?? t.accent, (_e, cx) => {
                  ed.type = ct.key;
                  cx.notify();
                }),
              ),
            ),
        ),
    )
    .child(
      h_flex()
        .gap(16)
        .child(
          v_flex()
            .gap(6)
            .child(div().text_size(11).text_color(t.dim).child("Status"))
            .child(
              h_flex()
                .gap(5)
                .children(
                  CARD_STATUSES.map((st) => {
                    const color =
                      st.key === "done" ? t.done : st.key === "doing" ? t.working : t.foreground;
                    return pill(`ed-st-${st.key}`, st.label, ed.status === st.key, color, (_e, cx) => {
                      ed.status = st.key;
                      cx.notify();
                    });
                  }),
                ),
            ),
        )
        .child(
          v_flex()
            .gap(6)
            .child(div().text_size(11).text_color(t.dim).child("Prioridade"))
            .child(
              h_flex()
                .gap(5)
                .children(
                  CARD_PRIORITIES.map((pr) => {
                    const color =
                      pr.key === "high" ? t.ansi1 : pr.key === "med" ? t.ansi2 : t.muted;
                    return pill(`ed-pr-${pr.key}`, pr.label, ed.priority === pr.key, color, (_e, cx) => {
                      ed.priority = pr.key;
                      cx.notify();
                    });
                  }),
                ),
            ),
        ),
    )
    .child(
      v_flex()
        .gap(5)
        .child(div().text_size(11).text_color(t.dim).child("Título"))
        .child(
          div()
            .id("ed-title-wrap")
            .h(36)
            .px(10)
            .flex()
            .items_center()
            .rounded(8)
            .border_1()
            .border_color(ed.focusField === "title" ? t.accent : t.input)
            .bg(t.background)
            .cursor_text()
            .child(Input.new(view.titleInput).w_full().text_size(12.8).text_color(t.foreground)),
        ),
    )
    .child(
      v_flex()
        .flex_1()
        .min_h(0)
        .gap(6)
        .child(
          h_flex()
            .items_center()
            .gap(6)
            .child(div().text_size(11).text_color(t.dim).child("Descrição / Checklist"))
            .child(div().flex_1())
            .child(
              miniBtn(
                "ed-paste-img",
                ed.imageBusy ? "Colando..." : "+ Colar img",
                "Colar imagem da área de transferência (Ctrl+V ou Ctrl+Shift+V)",
                (_e, cx) => pasteClipboardImage(view, p, cx),
              ),
            )
            .child(
              miniBtn(
                "ed-pick-img",
                "+ Arquivo",
                "Escolher arquivo de imagem ou arrastar para o modal",
                (_e, cx) => {
                  cx.spawn(async (cx) => {
                    try {
                      const picked = await pickFiles({ prompt: "Anexar imagem", multiple: true });
                      if (picked?.length) attachLocalImages(view, p, picked, cx);
                    } catch {
                      // User cancelled picker.
                    }
                  });
                },
              ),
            )
            .child(div().text_size(10.5).text_color(t.dim).child("Ctrl+Enter salva")),
        )
        .child(
          v_flex()
            .id("ed-body-slot")
            .relative()
            .flex_1()
            .min_h(0)
            .w_full()
            .overflow_hidden()
            .on_size_change((size, cx) => {
              const z = settings().zoom || 1;
              const h = Math.max(120, Math.floor(size.height / z));
              if (Math.abs(h - (ed.bodyBoxHeight || 0)) > 1) {
                ed.bodyBoxHeight = h;
                cx.notify();
              }
            })
            .child(
              Textarea.new(view.bodyInput)
                .absolute()
                .top(0)
                .left(0)
                .w_full()
                .h(ed.bodyBoxHeight || (ed.images.length > 0 ? 215 : 320))
                .p(10)
                .rounded(8)
                .border_1()
                .border_color(ed.focusField === "body" ? t.accent : t.input)
                .bg(t.background)
                .text_size(12.5)
                .text_color(t.foreground),
            ),
        )
        .when(Boolean(ed.imageNotice), (el) =>
          el.child(div().text_size(10.5).text_color(t.ansi1).child(ed.imageNotice)),
        )
        .when(ed.images.length > 0, (el) =>
          el.child(
            v_flex()
              .flex_none()
              .gap(5)
              .pt(2)
              .child(
                h_flex()
                  .items_center()
                  .justify_between()
                  .child(
                    div()
                      .text_size(10.5)
                      .text_color(t.dim)
                      .child(
                        `Imagens referenciadas (${ed.images.length}) · cards/${board?.spaceSlug || "space"}/refs`,
                      ),
                  )
                  .child(div().text_size(10).text_color(t.dim).child("Clique p/ abrir")),
              )
              .child(
                h_flex()
                  .id("ed-img-strip")
                  .w_full()
                  .h(72)
                  .gap(8)
                  .items_center()
                  .overflow_x_scroll()
                  .children(
                    ed.images.map((im) =>
                      div()
                        .id(`ed-img-${im.num}-${im.filename}`)
                        .flex_none()
                        .relative()
                        .w(112)
                        .h(68)
                        .rounded(6)
                        .overflow_hidden()
                        .border_1()
                        .border_color(t.border)
                        .bg(t.background)
                        .cursor_pointer()
                        .hover((s) => s.border_color(t.accent))
                        .tooltip(`${im.relPath || im.filename} — clique para abrir`)
                        .on_click((_e, cx) => {
                          const path = space?.machine
                            ? (im._localPreviewPath ? `${getPrimaryAppHome()}/${im._localPreviewPath}` : null)
                            : im.absPath;
                          if (!path) return;
                          const opener = herdrWindow?.()?.platform === "macos" ? "open" : "xdg-open";
                          cx.spawn(async () => {
                            await exec(opener, [path]).catch(() => {});
                          });
                        })
                        .when(Boolean(previewPath(im)), (box) =>
                          box.child(image(previewPath(im)).w(112).h(68)),
                        )
                        .child(
                          div()
                            .id(`ed-img-tag-${im.num}-${im.filename}`)
                            .absolute()
                            .left(4)
                            .bottom(4)
                            .px(5)
                            .py(1)
                            .rounded(4)
                            .bg(withAlpha(t.popover, "dd"))
                            .border_1()
                            .border_color(t.border)
                            .text_size(9.5)
                            .font_medium()
                            .text_color(t.foreground)
                            .cursor_pointer()
                            .tooltip(`Inserir [imagem ${im.num}] na descrição`)
                            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
                            .on_click((_e, cx) => {
                              cx.stop_propagation();
                              insertTokenAtCursor(view, `[imagem ${im.num}]`);
                              view.bodyInput?.focus();
                              cx.notify();
                            })
                            .child(`[imagem ${im.num}]`),
                        )
                        .child(
                          div()
                            .id(`ed-img-rm-${im.num}-${im.filename}`)
                            .absolute()
                            .top(4)
                            .right(4)
                            .size(18)
                            .rounded(9)
                            .bg(withAlpha(t.popover, "e0"))
                            .border_1()
                            .border_color(t.border)
                            .flex()
                            .items_center()
                            .justify_center()
                            .text_size(11)
                            .text_color(t.muted)
                            .cursor_pointer()
                            .hover((s) => s.bg(t.ansi1).text_color(t.accent_foreground).border_color(t.ansi1))
                            .tooltip(`Remover [imagem ${im.num}]`)
                            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
                            .on_click((_e, cx) => {
                              cx.stop_propagation();
                              removeAttachedImage(view, im, cx);
                            })
                            .child("×"),
                        ),
                    ),
                  ),
              ),
          ),
        ),
    )
    .child(
      h_flex()
        .pt(4)
        .gap(8)
        .items_center()
        .when(!ed.isNew && Boolean(existing), (el) =>
          el
            .child(
              btn("ed-delete", "Excluir", "danger", (_e, cx) => {
                if (!space) return;
                const unsaved = ed.addedImages ?? [];
                ed.addedImages = [];
                cx.spawn(async () => {
                  await removeImageFiles(unsaved, null, getBoardById(ed.spaceId));
                  await deleteCard(space, ed.cardId);
                  closeOverlay(p.overlay);
                });
              }),
            )
            .child(
              btn("ed-archive", existing.archived ? "Restaurar" : "Arquivar", "normal", (_e, cx) => {
                if (!space) return;
                const nextArchived = !existing.archived;
                cx.spawn(async () => {
                  await archiveCards(space, [ed.cardId], nextArchived);
                  closeOverlay(p.overlay);
                });
                notify({
                  title: nextArchived ? `Card #${existing.code} arquivado` : `Card #${existing.code} restaurado`,
                  body: existing.title,
                  level: "info",
                  timeout: 1800,
                });
              }),
            )
            .child(
              btn("ed-copy", "Copiar ref", "normal", (_e, cx) => {
                const ref = formatCardReference(board, existing);
                cx.write_to_clipboard(ref);
                cx.spawn(async () => {
                  await syncCardMarkdown(board, existing, space).catch(() => {});
                });
                notify({
                  title: `Referência #${existing.code} copiada`,
                  body: existing.title,
                  level: "info",
                  timeout: 1800,
                });
              }),
            ),
        )
        .child(div().flex_1())
        .child(btn("ed-cancel", "Cancelar", "normal", (_e, cx) => cancelEditor(view, p, cx)))
        .child(
          btn("ed-save", ed.isNew ? "Criar card" : "Salvar", "primary", (_e, cx) =>
            saveEditor(view, p, cx),
          ),
        ),
    );
}
