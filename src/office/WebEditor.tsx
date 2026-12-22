import { useEffect, useRef, useState, type RefObject } from "react";
import { createPortal, flushSync } from "react-dom";
import { createViewerController, DocViewer, type DocumentClient, type ViewerController } from "@p10node/office-engine";
import workerUrl from "@p10node/office-engine/worker?url";
import { useTheme } from "../theme";
import { extension } from "../../shared/drive";
import { outputType } from "./formats";

// Serve this as a normal same-origin asset. Mail and the editor can both
// disallow inline scripts, eval and workers created from arbitrary blobs.
const worker = () => new Worker(workerUrl, { type: "module", name: "Flare Office" });
const narrow = "(max-width: 600px)";

// A late formatting render (notably Insert link in WebKit) can put back the
// highlighted text after Home/End has moved the caret. The next typed symbol
// would replace the link. Only correct a re-selection during this repaint.
function keepNavigation(pages: Element, end: boolean) {
  const selection = document.getSelection();
  if (!selection || selection.isCollapsed || !pages.contains(selection.anchorNode)) return;
  const text = selection.toString();
  const observer = new MutationObserver(() => {
    observer.disconnect();
    if (document.activeElement === pages && !selection.isCollapsed && selection.toString() === text) {
      if (end) selection.collapseToEnd();
      else selection.collapseToStart();
    }
  });
  observer.observe(pages, { childList: true, subtree: true, attributes: true });
  requestAnimationFrame(() => requestAnimationFrame(() => observer.disconnect()));
}

// The engine mounts panels alongside the document. Keep the overflow menu
// from covering the new panel, and return to the editor when it closes.
function connectControls(root: HTMLElement, controller: ViewerController, showSlides: (element: HTMLElement | null) => void) {
  const panels = new Map<HTMLElement, MutationObserver>();
  function enter(event: FocusEvent) {
    if (!(event.target instanceof Element)) return;
    const panel = event.target.closest<HTMLElement>(".de-find, .de-dialog-back, .de-present, .de-cm-panel");
    // A function picked from More can start an unfinished formula. Escape
    // should cancel that entry instead of only closing the overflow menu.
    if (panel || event.target.matches(".de-cell-edit")) {
      root.querySelector<HTMLButtonElement>(".de-ebar-morewrap > button[aria-expanded=true]")?.click();
    }
    if (!panel?.parentElement || panels.has(panel)) return;
    const slides = panel.matches(".de-present");
    if (slides) showSlides(panel);
    const previous = event.relatedTarget;
    const observer = new MutationObserver(() => {
      if (panel.isConnected) return;
      observer.disconnect();
      panels.delete(panel);
      if (slides) showSlides(null);
      if (document.activeElement === document.body && previous instanceof HTMLElement && root.contains(previous)) {
        previous.focus({ preventScroll: true });
      }
    });
    observer.observe(panel.parentElement, { childList: true });
    panels.set(panel, observer);
  }
  function keydown(event: KeyboardEvent) {
    if (event.isComposing || event.defaultPrevented) return;
    if ((event.key === "Home" || event.key === "End") && !event.shiftKey &&
        event.target instanceof Element && event.target.matches(".de-pages.de-editing")) {
      keepNavigation(event.target, event.key === "End");
    }
    if (event.key !== "Escape" || root.querySelector(".de-dialog-back, .de-present, .de-dd-pop")) return;
    const open = root.querySelectorAll<HTMLButtonElement>(".de-tb-color > button[aria-expanded=true]");
    if (!open.length) return;
    event.preventDefault();
    event.stopPropagation();
    open[open.length - 1].click();
  }
  // Firefox can deliver a tap's mouse down and up in the same task. The
  // slide editor subscribes to mouseup after rendering the selected shape.
  function finishSelection(event: MouseEvent) {
    if (event.target instanceof Element && event.target.closest(".de-slide-editable [data-sid]") &&
        !event.target.closest(".de-txt-edit")) flushSync(() => {});
  }
  // WebKit places the caret under the pointer after the toolbar selects the
  // current font size on focus. Keep that selection for the first click.
  function focusSize(event: MouseEvent) {
    const field = event.target;
    if (event.button === 0 && field instanceof HTMLInputElement && field.matches(".de-size-input") &&
        !field.disabled && field !== document.activeElement) {
      event.preventDefault();
      field.focus();
    }
  }
  // WebKit treats an unhandled Backspace as history navigation. This can
  // cancel a worker's file read even if the user dismisses the leave prompt.
  // Run after the editor has handled shape deletion and other shortcuts.
  function preventBack(event: KeyboardEvent) {
    if (event.key !== "Backspace" || event.defaultPrevented || event.isComposing) return;
    const target = event.target;
    if (target instanceof HTMLElement && !target.isContentEditable && !target.matches("input, textarea, select") &&
        (target === document.body || target.closest(".office-editor"))) event.preventDefault();
  }
  // Switching back to Edit remounts the toolbar. An unchanged browser
  // selection emits no selectionchange, leaving the new toolbar disabled.
  let editing = controller.snapshot().editing, frame = 0;
  const stop = controller.subscribe(() => {
    const next = controller.snapshot().editing;
    if (next === editing) return;
    editing = next;
    cancelAnimationFrame(frame);
    if (editing) frame = requestAnimationFrame(() => {
      if (document.activeElement === document.body || document.activeElement?.matches(".web-office .de-bar > .de-mode-on:not([aria-pressed])")) {
        root.querySelector<HTMLElement>(".de-cell-sink, .de-main .de-scroll")?.focus({ preventScroll: true });
      }
      if (document.activeElement?.matches(".web-office .de-pages")) document.dispatchEvent(new Event("selectionchange"));
    });
  });
  root.addEventListener("focusin", enter);
  root.addEventListener("keydown", keydown, true);
  root.addEventListener("mousedown", focusSize, true);
  root.addEventListener("mouseup", finishSelection, true);
  window.addEventListener("keydown", preventBack);
  return () => {
    stop();
    cancelAnimationFrame(frame);
    for (const observer of panels.values()) observer.disconnect();
    root.removeEventListener("focusin", enter);
    root.removeEventListener("keydown", keydown, true);
    root.removeEventListener("mousedown", focusSize, true);
    root.removeEventListener("mouseup", finishSelection, true);
    window.removeEventListener("keydown", preventBack);
  };
}

// The viewer follows the caret vertically. On phones at actual size, a line
// can be wider than the viewport. Pan within the page without changing its
// margins, line breaks or saved print layout.
function followCaret() {
  let first = true;
  const media = matchMedia(narrow);
  function reveal() {
    if (!media.matches) return;
    const selection = document.getSelection();
    const pages = document.activeElement;
    if (!selection?.isCollapsed || !selection.rangeCount || !pages?.matches(".web-office .de-pages") ||
        !pages.contains(selection.focusNode)) return;
    const scroll = pages.closest(".de-scroll");
    if (!scroll || scroll.scrollWidth <= scroll.clientWidth) return;
    const caret = selection.getRangeAt(0).getBoundingClientRect();
    if (!caret.height) return;
    const x = caret.left - scroll.getBoundingClientRect().left;
    if (first || x < 12) scroll.scrollLeft += x - 22;
    else if (x > scroll.clientWidth - 12) scroll.scrollLeft += x - scroll.clientWidth + 48;
    first = false;
  }
  reveal();
  document.addEventListener("selectionchange", reveal);
  return () => document.removeEventListener("selectionchange", reveal);
}

export type EditorCommands = Pick<ViewerController, "snapshot" | "save">;

// These commands can still be waiting on the worker when the user hits Save.
// The controller flushes typed cells and slide text itself, but doesn't wait
// for these acknowledgements (e.g. a link ID is needed to finish a text edit).
const pendingCommands = new Set([
  "docx.link", "docx.image", "docx.style", "docx.styleSet", "docx.page", "docx.hf",
  "xlsx.format", "xlsx.bookOp", "xlsx.sheetOp", "pptx.shapes", "pptx.slides", "pptx.image",
]);
type CommandArgs<T> = T extends [unknown, ...infer Args] ? Args : never;
function bindCommands(client: DocumentClient, controller: ViewerController, commands: RefObject<EditorCommands | null>) {
  const writes = new Set<Promise<unknown>>();
  const track: DocumentClient["interceptor"] = (method, args) => {
    if (!pendingCommands.has(method)) return;
    // The interceptor receives the original tuple as unknown[]. Forward it unchanged.
    const write = client.direct(method, ...args as CommandArgs<Parameters<typeof client.direct<typeof method>>>);
    writes.add(write);
    const done = () => writes.delete(write);
    write.then(done, done);
    return write;
  };
  if (!client.interceptor) client.interceptor = track;
  commands.current = {
    snapshot: controller.snapshot,
    async save() {
      if (writes.size) await Promise.all(writes);
      await controller.save();
    },
  };
  return () => {
    if (client.interceptor === track) client.interceptor = undefined;
    commands.current = null;
  };
}

type Props = {
  source: File;
  commands: RefObject<EditorCommands | null>;
  onReady(): void;
  onFailed(message: string): void;
  onDirty(dirty: boolean): void;
  onRename(name: string): void;
  onSave(blob: Blob, name: string): Promise<void>;
  onError(message: string): void;
};
export default function WebEditor({ source, commands, onReady, onFailed, onDirty, onRename, onSave, onError }: Props) {
  const [controller] = useState(createViewerController);
  const host = useRef<HTMLDivElement>(null);
  const [slides, showSlides] = useState<HTMLElement | null>(null);
  useEffect(() => connectControls(host.current!, controller, showSlides), [controller]);
  const { theme } = useTheme();
  const [client, setClient] = useState<DocumentClient>();
  const [parsed, setParsed] = useState(false);
  const ext = extension(source.name);
  const [zoom] = useState<number | "fit">(() =>
    (outputType(ext) === "docx" || ext === "md") && matchMedia(narrow).matches ? 1 : "fit");
  useEffect(() => {
    if (client?.kind === "docx") return followCaret();
  }, [client]);
  useEffect(() => {
    if (!client) return;
    const expected = outputType(ext);
    if (client.info.from || client.info.ext || (expected === "md" ? client.info.imported !== "markdown" :
        client.kind !== expected || (client.info.imported && ext !== "csv"))) {
      onFailed("The contents don’t match a supported document format. Check the file extension.");
      return;
    }
    if (!parsed) return;
    // During progressive loading the worker cannot export yet.
    let unbind: (() => void) | undefined;
    const check = () => {
      if (!commands.current && !controller.snapshot().loading && controller.snapshot().kind) {
        unbind = bindCommands(client, controller, commands);
        onReady();
      }
    };
    const stop = controller.subscribe(check);
    check();
    return () => { stop(); unbind?.(); };
  }, [client, commands, controller, ext, onFailed, onReady, parsed]);
  return <div ref={host} style={{ height: "100%" }}>
    <DocViewer src={source} worker={worker} controller={controller} zoom={zoom}
      theme={{ mode: theme, tokens: { accent: "var(--accent)", accentInk: "var(--accent-text)", chrome: "var(--surface)", border: "var(--border)" } }}
      className="web-office" style={{ height: "100%" }} editable allowOpen={false} captureSelectAll={false}
      onLoad={(next) => {
        setClient(next);
        if (next.kind === "docx") {
          next.on("docx:done", ({ error }) => {
            if (error) onFailed("Office could only read part of this document. Download the original to keep all of its contents.");
            else setParsed(true);
          });
        } else setParsed(true);
      }} onDirtyChange={onDirty} onSave={onSave}
      onRename={(value) => onRename(value.slice(0, value.lastIndexOf(".")))}
      onError={() => client ? onError("The editor couldn’t finish that operation. Your changes are still open.") :
        onFailed("Office couldn’t open this file. It may be incomplete, password protected or unsupported.")} />
    {slides && createPortal(<button type="button" className="exit-presentation" onClick={(event) => {
      event.stopPropagation();
      slides.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Escape" }));
    }}>Exit slideshow</button>, slides)}
  </div>;
}
