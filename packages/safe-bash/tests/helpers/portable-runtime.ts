import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";
import { resolveObjectURL } from "node:buffer";
import { Worker } from "node:worker_threads";
import { createContext, runInContext } from "node:vm";
import { build } from "esbuild";

const bundles = new Map<string, Promise<string>>();

export async function portableRuntime(contents: string, options: { removeBuffer?: boolean; bootstrapBuffer?: boolean } = {}) {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  contents = (options.bootstrapBuffer ? 'import "./src/portable-buffer.ts";\n' : '') + contents;
  if (!bundles.has(contents)) {
    bundles.set(contents, build({
      absWorkingDir: root, bundle: true, write: false, metafile: true, platform: "browser",
      conditions: ["worker", "browser"], define: { "import.meta.url": JSON.stringify("https://portable.invalid/bundle.js") }, loader: { ".wasm": "binary" }, format: "cjs", sourcemap: false,
      stdin: { contents, resolveDir: root },
    }).then(result => {
      assert.deepEqual(Object.values(result.metafile!.outputs).flatMap(output => output.imports), []);
      return result.outputFiles![0]!.text;
    }));
  }
  const code = await bundles.get(contents)!;
  // Injected Web APIs throw host TypeErrors, so preserve their error identity too.
  const realm = createContext({ TextEncoder, TextDecoder, TypeError, Uint8Array, ArrayBuffer, TransformStream,
    ReadableStream, WritableStream, AbortController, AbortSignal, setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask,
    async fetch(url: URL) {
      assert.equal(url.origin, "https://portable.invalid");
      assert.ok(url.pathname === "/runtime/jq.cjs" || url.pathname === "/runtime/jq.wasm");
      const asset = new URL(`./runtime/${url.pathname.slice(9)}`, import.meta.resolve("safe-bash-command-jq-wasm"));
      return new Response(await readFile(asset));
    },
    Worker: class {
      onmessage?: (event: { data: unknown }) => void;
      onerror?: (event: { message: string }) => void;
      private readonly worker: Promise<Worker>;
      constructor(url: string) {
        this.worker = resolveObjectURL(url)!.text().then(source => {
          const worker = new Worker(`
            const { parentPort, workerData } = require("node:worker_threads");
            const { createContext, runInContext } = require("node:vm");
            const realm = createContext({ TextEncoder, TextDecoder, Uint8Array, ArrayBuffer,
              SharedArrayBuffer, Atomics, crypto: globalThis.crypto, performance, setTimeout, clearTimeout, setInterval, clearInterval,
              URL, Blob, fetch, importScripts() { throw new Error("Unexpected worker import"); },
              postMessage: value => parentPort.postMessage(value), close: () => process.exit(0) });
            runInContext("self = globalThis", realm);
            runInContext(workerData, realm);
            parentPort.on("message", data => realm.onmessage({ data }));
          `, { eval: true, workerData: source });
          worker.on("message", data => this.onmessage?.({ data }));
          worker.on("error", error => this.onerror?.({ message: error.message }));
          return worker;
        });
      }
      postMessage(value: unknown) { void this.worker.then(worker => worker.postMessage(value)); }
      terminate() { void this.worker.then(worker => worker.terminate()); }
    },
    crypto: globalThis.crypto, structuredClone, performance, URL, FormData, Blob, Headers, Response, Request, btoa, atob });
  assert.equal(runInContext("typeof Buffer + ':' + typeof process + ':' + typeof setImmediate", realm), "undefined:undefined:undefined");
  const api = runInContext(`(function(){ const module = { exports: {} }; ${code}; return module.exports; })()`, realm);
  assert.equal(runInContext("typeof Buffer + ':' + typeof process + ':' + typeof setImmediate", realm), "undefined:undefined:undefined");
  if (options.removeBuffer) {
    runInContext("delete globalThis.Buffer", realm);
    assert.equal(runInContext("typeof Buffer", realm), "undefined");
  }
  return { api: api as typeof import("../../src/core.js"), buffer: realm.Buffer as typeof Buffer };
}
