import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { Miniflare } from "miniflare";
import { expect, it } from "vitest";
import { workerdBundle } from "../../../scripts/workerd-bundle.fixture.js";

it("runs an agent over portable storage without Node compatibility", async () => {
  const bundle = await build({ stdin: { resolveDir: fileURLToPath(new URL(".", import.meta.url)), contents: `
import * as runtime from "./index.ts";
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile, statFusePath } from "@poe-code/safe-fs/core";
import { toAcpModelResponse } from "./testing/model-response.js";
export async function run() {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/repo/home", { recursive: true });
  await writeFuseFile(fs, "/repo/sample.txt", new TextEncoder().encode("Café needle"));
  const results = [];
  await runtime.agent({ fs, cwd: "/repo", homeDir: "/repo/home" })
    .use(runtime.filesPlugin())
    .use({ name: "inspect", async setup(api) {
      const unexpected = () => { throw new Error("Unexpected agent spawn"); };
      const ctx = { runtime: api.runtime, signal: api.signal, fork: unexpected, spawn: unexpected };
      for (const [name, args] of [
        ["read_file", { path: "sample.txt" }],
        ["glob", { pattern: "**/*.txt" }],
        ["grep", { pattern: "needle", path: "sample.txt", line_numbers: true }]
      ]) results.push((await api.getTool(name).invoke(args, ctx).next()).value);
    } })
    .run("Inspect", { logPath: "/repo/transcript.jsonl", acpModel: { complete: async () => toAcpModelResponse({ content: "done" }) } });
  const transcript = (await statFusePath(fs, "/repo/transcript.jsonl")).type;
  const web = runtime.webPlugin({ fetch: async () => new Response("<h1>Café</h1><p>Portable page</p>", { headers: { "content-type": "text/html" } }) });
  const fetched = await web.tools.find(tool => tool.name === "fetch_url").call({ url: "https://example.com" }, { signal: new AbortController().signal });
  return { results, transcript, fetched };
}` }, bundle: true, write: false, platform: "browser", conditions: ["workerd"], format: "esm",
    loader: { ".wasm": "copy" }, outdir: "/memory/poe-agent", logLevel: "silent" });
  const worker = new Miniflare({ compatibilityDate: "2026-07-01", cf: false,
    ...workerdBundle(bundle, "export default { async fetch() { return Response.json(await api.run()); } };") });
  try {
    const response = await worker.dispatchFetch("https://agent.test");
    expect(response.status).toBe(200);
    const result = await response.json() as { results: string[]; transcript: string; fetched: string };
    expect(result.results).toEqual(["Café needle", "sample.txt", "sample.txt:1:Café needle"]);
    expect(result.transcript).toBe("file");
    expect(result.fetched).toContain("# Café");
  } finally { await worker.dispose(); }
});
