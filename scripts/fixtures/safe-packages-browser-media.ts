import assert from "node:assert/strict";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { resolveObjectURL } from "node:buffer";
import { Worker } from "node:worker_threads";
import { installedPackage } from "../safe-bash-published.fixture.js";

function createBrowserWorker(NativeWorker: typeof Worker, resolveBlob: typeof resolveObjectURL, bootstrap: string) {
  return class {
    onmessage?: (event: { data: unknown }) => void;
    onerror?: (event: { message: string }) => void;
    private readonly worker: Promise<Worker>;
    constructor(url: string, options: { name?: string } = {}) {
      this.worker = resolveBlob(url)!.text().then(source => {
        const worker = new NativeWorker(bootstrap, {
          eval: true, workerData: { source, name: options.name, bootstrap },
        });
        worker.on("message", data => this.onmessage?.({ data }));
        worker.on("error", error => this.onerror?.({ message: (error as Error).message }));
        return worker;
      });
    }
    postMessage(value: unknown) { void this.worker.then(worker => worker.postMessage(value)); }
    terminate() { void this.worker.then(worker => worker.terminate()); }
  };
}

const workerBootstrap = `
  const { parentPort, workerData, Worker } = require("node:worker_threads");
  const { createContext, runInContext } = require("node:vm");
  const { resolveObjectURL } = require("node:buffer");
  const BrowserWorker = (${createBrowserWorker.toString()})(Worker, resolveObjectURL, workerData.bootstrap);
  const realm = createContext({ TextEncoder, TextDecoder, Uint8Array, ArrayBuffer,
    SharedArrayBuffer, Atomics, crypto: globalThis.crypto, performance,
    setTimeout, clearTimeout, setInterval, clearInterval, URL, Blob, fetch,
    Worker: BrowserWorker, WorkerGlobalScope: class {}, name: workerData.name,
    location: { href: "https://portable.invalid/worker.js" },
    importScripts() { throw new Error("Unexpected worker import"); },
    postMessage: value => parentPort.postMessage(value), close: () => process.exit(0) });
  runInContext("self = globalThis", realm);
  runInContext(workerData.source, realm);
  parentPort.on("message", data => realm.onmessage({ data }));
`;

// Execute the published browser worker with Web APIs and its actual WASM assets.
export const browserMedia = {
  async fetch(input: URL | string) {
    const url = new URL(input);
    assert.equal(url.origin, "https://portable.invalid");
    const assets = new Map<string, string>([
      ["jq", "safe-bash-command-jq-wasm", "wasm"],
      ["ffmpeg", "safe-bash-command-ffmpeg-wasm", "wasm.br"],
      ["ffprobe", "safe-bash-command-ffmpeg-wasm", "wasm.patch.gz"],
      ["magick", "safe-bash-command-imagemagick-wasm", "wasm.br"],
    ].flatMap(([name, pkg, wasmExtension]) => ["cjs", wasmExtension].map(extension => [
      `/runtime/${name}.${extension}`, path.join(installedPackage(pkg!), "dist/runtime", `${name}.${extension}`),
    ] as const)));
    const asset = assets.get(url.pathname);
    assert.ok(asset, `Unexpected browser asset: ${url}`);
    return new Response(await readFile(asset));
  },
  Worker: createBrowserWorker(Worker, resolveObjectURL, workerBootstrap),
  URL, Blob, Response, Request, Headers, setInterval, clearInterval,
};
