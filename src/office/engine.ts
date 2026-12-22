// Emscripten expects a classic script and a single canvas per page. A full page
// navigation releases all engine threads and the in-memory filesystem.
type OfficeModule = {
  canvas: HTMLCanvasElement;
  uno_scripts: string[];
  uno_main?: Promise<MessagePort>;
  wasmBinary?: Uint8Array;
  getPreloadedPackage?(): ArrayBuffer;
  locateFile(path: string): string;
  onAbort(): void;
  printErr(message: string): void;
};
type OfficeWindow = Window & {
  Module?: OfficeModule; canvas?: HTMLCanvasElement;
  FS?: { readFile(path: string): Uint8Array; writeFile(path: string, data: Uint8Array): void };
};
const root = "/office-engine/";

async function unpack(name: string, count: number, signal: AbortSignal, progress: () => void) {
  const chunks = await Promise.all(Array.from({ length: count }, async (_, i) => {
    const res = await fetch(`${root}${name}.${i}.bin`, { signal, redirect: "error", credentials: "same-origin" });
    if (!res.ok || res.headers.get("Content-Type")?.includes("text/html")) throw new Error("Office assets unavailable.");
    const blob = await res.blob();
    progress();
    return blob;
  }));
  signal.throwIfAborted();
  const stream = new Blob(chunks).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).arrayBuffer();
}

export type Engine = { exportFile(): Promise<Blob> };
export async function openEngine(canvas: HTMLCanvasElement, extension: string, bytes: ArrayBuffer | undefined,
  signal: AbortSignal, report: (value: string) => void, stopped: (message: string) => void): Promise<Engine> {
  const host = window as OfficeWindow;
  if (!window.crossOriginIsolated || typeof SharedArrayBuffer === "undefined" || typeof DecompressionStream === "undefined") {
    throw new Error("This browser cannot start desktop LibreOffice. Use the web editor instead.");
  }
  if (((navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8) < 4) {
    throw new Error("Desktop LibreOffice needs more memory. Use the web editor instead.");
  }
  let loaded = 0;
  const progress = () => report(`Loading Office · ${++loaded} of 6 parts`);
  const [wasm, data] = await Promise.all([unpack("soffice.wasm", 4, signal, progress), unpack("soffice.data", 2, signal, progress)]);
  signal.throwIfAborted();
  report("Opening document…");
  return new Promise<Engine>((resolve, reject) => {
    const script = document.createElement("script");
    let started = false, failed = false;
    let pending: { resolve(blob: Blob): void; reject(error: Error): void; timer: number } | undefined;
    const timeout = window.setTimeout(() => fail(), 90000);
    function fail() {
      if (failed) return;
      failed = true;
      window.clearTimeout(timeout);
      if (pending) {
        window.clearTimeout(pending.timer);
        pending.reject(new Error("Desktop LibreOffice stopped during export."));
        pending = undefined;
      }
      if (started && !signal.aborted) stopped("Desktop LibreOffice stopped. Reopen the last saved version in the web editor.");
      else reject(new Error("Desktop LibreOffice couldn’t open this file. Try the web editor."));
    }
    host.canvas = canvas;
    const config: OfficeModule = {
      canvas, wasmBinary: new Uint8Array(wasm), getPreloadedPackage: () => data,
      locateFile: (path) => root + path,
      uno_scripts: [`${root}zeta.js`, "/office-thread.js"],
      onAbort: fail,
      // Qt emits internal diagnostics (including document data) to stderr.
      // Surface failures through onAbort/the message port instead.
      printErr: () => {},
    };
    host.Module = config;
    script.onerror = fail;
    script.onload = async () => {
      try {
        const port = await config.uno_main;
        if (!port || signal.aborted) return fail();
        port.onmessage = ({ data: status }) => {
          if (signal.aborted || failed) return;
          try {
            if (status === "ready") {
              delete config.getPreloadedPackage;
              delete config.wasmBinary;
              if (bytes) host.FS!.writeFile(`/tmp/input.${extension}`, new Uint8Array(bytes));
              port.postMessage({ action: "open", extension, blank: !bytes });
            } else if (status === "opened") {
              clearTimeout(timeout);
              window.dispatchEvent(new Event("resize"));
              const editor: Engine = {
                exportFile: () => new Promise<Blob>((done, error) => {
                  if (pending) return error(new Error("Office is still exporting."));
                  pending = { resolve: done, reject: error, timer: window.setTimeout(fail, 45000) };
                  port.postMessage({ action: "save" });
                }),
              };
              // Qt finishes arranging its panels after the UNO model opens.
              // Let that resize settle before accepting the first keystroke.
              window.setTimeout(() => {
                if (!signal.aborted && !failed) { started = true; resolve(editor); }
              }, 1000);
            } else if (status === "saved" && pending) {
              const output = host.FS!.readFile(`/tmp/output.${extension}`);
              if (!output.length) return fail();
              clearTimeout(pending.timer);
              pending.resolve(new Blob([new Uint8Array(output)]));
              pending = undefined;
            } else if (status === "failed" && pending) {
              clearTimeout(pending.timer);
              pending.reject(new Error("Export failed. Finish the current edit and try again."));
              pending = undefined;
            } else if (status === "failed") fail();
          } catch { fail(); }
        };
      } catch { fail(); }
    };
    signal.addEventListener("abort", fail, { once: true });
    script.src = `${root}soffice.js`;
    document.body.appendChild(script);
  });
}
