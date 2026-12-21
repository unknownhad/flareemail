import { createHash } from "node:crypto";
import { readFile, mkdir, writeFile, mkdtemp, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { staticBindings } from "./office-bindings.mjs";
import { projectRoot } from "../installer/paths.mjs";

// Self-host the checked build only. Neither Vite nor a browser fetches code
// from a third-party CDN. An upstream release change requires a new review.
const files = {
  "soffice.js": "5143e5354f470b87f86ba272bcfef857bd13e6f07b59666e48a7ccb89643cd77",
  "soffice.data.js.metadata": "5d9d909d0b9b38443c0f19704032d0fc12d654f6c9c24c2c3b237739c4848ae3",
  "soffice.data": "3dab0a5448e599dccc1b1e69f4f86ea9eb30777c3f1ed7b9c386a5f4163e361c",
  "soffice.wasm": "9ebd9a487e849a24b9c69f843ebdb451709c27b7722c010e36846433474a5bd4",
  "zeta.js": "ee633709bfa1de3221e8f68beb395f68fd5ff00cab9e33ba22e97e8271b348b4",
};
const source = process.argv[2];
if (!source) throw new Error("Provide a directory with the five Office files, or use --download to fetch the pinned build.");
const base = join(projectRoot, ".wrangler");
const destination = join(base, "flare-office-v1");
if (source === "--remove") {
  await rm(destination, { recursive: true, force: true });
  console.log("Office engine removed from future builds in this checkout.");
  process.exit(0);
}
await mkdir(base, { recursive: true });
const stage = await mkdtemp(join(base, "office-stage-"));
async function download(name) {
  const url = name === "zeta.js" ?
    "https://raw.githubusercontent.com/allotropia/zetajs/b3dec98af5dc4c059a260afd6db0bf0fe38c6384/source/zeta.js" :
    `https://cdn.zetaoffice.net/zetaoffice_latest/${name}`;
  const response = await fetch(url, { signal: AbortSignal.timeout(120000) });
  if (!response.ok) throw new Error(`Office download failed for ${name}: ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}
try {
  for (const [name, expected] of Object.entries(files)) {
    const bytes = source === "--download" ? await download(name) : await readFile(join(source, name));
    if (createHash("sha256").update(bytes).digest("hex") !== expected) throw new Error(`Unrecognized ${name}. Installation stopped.`);
    console.log(`Verified ${name}`);
    if (name === "soffice.wasm" || name === "soffice.data") {
      const compressed = gzipSync(bytes, { level: 6 });
      const parts = name === "soffice.wasm" ? 4 : 2;
      const length = Math.ceil(compressed.byteLength / parts);
      if (length > 24 * 1024 * 1024) throw new Error("Office asset too large.");
      for (let i = 0; i < parts; i++) {
        await writeFile(join(stage, `${name}.${i}.bin`), compressed.subarray(i * length, (i + 1) * length));
      }
    } else {
      await writeFile(join(stage, name), name === "soffice.js" ? staticBindings(bytes.toString("utf8")) : bytes);
    }
  }
  await rm(destination, { recursive: true, force: true });
  await rename(stage, destination);
  console.log("Office engine prepared. Future builds in this checkout will include it.");
} finally {
  await rm(stage, { recursive: true, force: true });
}
