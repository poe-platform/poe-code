import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";

it("isolates static pages and workers while preserving their responses", async () => {
  const listeners = new Map();
  const source = await readFile(new URL("../public/isolation.js", import.meta.url), "utf8");
  const original = new Response("runtime bytes", { headers: { "Content-Type": "application/wasm" } });
  runInNewContext(source, {
    self: { addEventListener: (name: string, listener: unknown) => listeners.set(name, listener) },
    fetch: async () => original,
    Headers, Response
  });
  let response: Promise<Response> | undefined;
  listeners.get("fetch")({
    request: new Request("https://playground.test/assets/runtime/jq.wasm"),
    respondWith: (value: Promise<Response>) => { response = value; }
  });
  const isolated = await response!;
  expect(isolated.headers.get("Cross-Origin-Opener-Policy")).toBe("same-origin");
  expect(isolated.headers.get("Cross-Origin-Embedder-Policy")).toBe("require-corp");
  expect(isolated.headers.get("Content-Type")).toBe("application/wasm");
  expect(await isolated.text()).toBe("runtime bytes");
});
