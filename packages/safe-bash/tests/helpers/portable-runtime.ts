import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";
import { build } from "esbuild";

export async function portableRuntime(contents: string, options: { removeBuffer?: boolean; bootstrapBuffer?: boolean } = {}) {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const result = await build({
    absWorkingDir: root, bundle: true, write: false, metafile: true, platform: "browser",
    conditions: ["worker", "browser"], loader: { ".wasm": "binary" }, format: "cjs", sourcemap: false,
    stdin: { contents: (options.bootstrapBuffer ? 'import "./src/portable-buffer.ts";\n' : '') + contents, resolveDir: root },
  });
  assert.deepEqual(Object.values(result.metafile!.outputs).flatMap(output => output.imports), []);
  // Injected Web APIs throw host TypeErrors, so preserve their error identity too.
  const realm = createContext({ TextEncoder, TextDecoder, TypeError, Uint8Array, ArrayBuffer, TransformStream,
    ReadableStream, WritableStream, AbortController, AbortSignal, setTimeout, clearTimeout, queueMicrotask,
    crypto: globalThis.crypto, structuredClone, performance, URL, FormData, Blob, Headers, Response, Request, btoa, atob });
  assert.equal(runInContext("typeof Buffer + ':' + typeof process + ':' + typeof setImmediate", realm), "undefined:undefined:undefined");
  const api = runInContext(`(function(){ const module = { exports: {} }; ${result.outputFiles![0]!.text}; return module.exports; })()`, realm);
  assert.equal(runInContext("typeof Buffer + ':' + typeof process + ':' + typeof setImmediate", realm), "undefined:undefined:undefined");
  if (options.removeBuffer) {
    runInContext("delete globalThis.Buffer", realm);
    assert.equal(runInContext("typeof Buffer", realm), "undefined");
  }
  return { api: api as typeof import("../../src/core.js"), buffer: realm.Buffer as typeof Buffer };
}
