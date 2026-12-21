import { useEffect, useState, type RefObject } from "react";
import { createViewerController, DocViewer, type DocumentClient, type ViewerController } from "@p10node/office-engine";
import workerUrl from "@p10node/office-engine/worker?url";
import { useTheme } from "../theme";
import { extension } from "../../shared/drive";
import { outputType } from "./formats";

// Serve this as a normal same-origin asset. Mail and the editor can both
// disallow inline scripts, eval and workers created from arbitrary blobs.
const worker = () => new Worker(workerUrl, { type: "module", name: "Flare Office" });
const narrow = "(max-width: 600px)";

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

type Props = {
  source: File;
  commands: RefObject<ViewerController | null>;
  onReady(): void;
  onFailed(message: string): void;
  onDirty(dirty: boolean): void;
  onRename(name: string): void;
  onSave(blob: Blob, name: string): Promise<void>;
  onError(message: string): void;
};
export default function WebEditor({ source, commands, onReady, onFailed, onDirty, onRename, onSave, onError }: Props) {
  const [controller] = useState(createViewerController);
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
    function check() {
      if (!commands.current && !controller.snapshot().loading && controller.snapshot().kind) {
        commands.current = controller;
        onReady();
      }
    }
    const stop = controller.subscribe(check);
    check();
    return () => { stop(); commands.current = null; };
  }, [client, commands, controller, ext, onFailed, onReady, parsed]);
  return <DocViewer src={source} worker={worker} controller={controller} zoom={zoom}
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
      onFailed("Office couldn’t open this file. It may be incomplete, password protected or unsupported.")} />;
}
