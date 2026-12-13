import path from "node:path";
import {readFile} from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { build, type BuildResult } from "esbuild";
import { Miniflare } from "miniflare";
import { beforeAll, expect, it } from "vitest";
import { publishedEntry, publishedOptions } from "./safe-bash-published.fixture.js";
import type { Document, FilterCapability } from "safe-bash-command-pandoc";
import { wasmVmFixture } from "./wasm-vm.fixture.js";
import { workerdBundle } from "./workerd-bundle.fixture.js";

let result: BuildResult;
let script: string;
let published: BuildResult;
const wasm = wasmVmFixture();
const root = fileURLToPath(new URL("../", import.meta.url));
beforeAll(async () => {
  const options = publishedOptions("workerd");
  result = await build({
    ...options, entryPoints: undefined, splitting: false, sourcemap: false,
    plugins: [...options.plugins!, wasm.plugin],
    format: "cjs", logLevel: "silent",
    stdin: {
      contents: 'export * from "@poe-platform/safe-bash/commands/pandoc";',
      resolveDir: path.join(root, "packages/safe-bash")
    }
  });
  script = result.outputFiles!.find(file => file.path.endsWith(".js"))!.text;
  const packageRoot = path.join(root, "packages/safe-bash");
  const manifest = JSON.parse(await readFile(path.join(packageRoot, "package.json"), "utf8"));
  published = await build({
    stdin: {resolveDir: packageRoot, contents: [
      `export * from "${manifest.exports["./commands/pandoc"].workerd}";`,
      `export {createSipsCommand} from "${manifest.exports["./commands/sips"].workerd}";`,
      `export {createShufCommand} from "${manifest.exports["./commands/shuf"].workerd}";`,
    ].join("\n")},
    bundle: true, platform: "browser", conditions: ["workerd"], format: "esm", write: false, metafile: true,
    logLevel: "silent", loader: {".wasm": "copy"},
    outdir: path.join(root, "out/pandoc-qualification"),
  });
  expect([...new Set(Object.values(published.metafile!.outputs).flatMap(output =>
    output.imports.filter(entry => entry.external).map(entry => entry.path)
  ))].sort()).toEqual([]);
});

it("uses prepared Pandoc adapters in the standalone browser shell build", async () => {
  const imports = Object.values(result.metafile!.outputs).flatMap(output => output.imports);
  expect([...new Set(imports.filter(entry => entry.external).map(entry => entry.path))]).toEqual([]);
  const module = { exports: {} as {
    createLuaFilterCapability: (load: () => Promise<Uint8Array>) => FilterCapability;
    createPandocCommand: () => { name: string };
  } };
  runInNewContext(script, {
    module, Uint8Array, TextEncoder, TextDecoder, AbortController, AbortSignal, wasmModules: wasm.wasmModules,
  }, { contextCodeGeneration: { strings: false, wasm: false } });
  expect(module.exports.createPandocCommand().name).toBe("pandoc");
  const filter = module.exports.createLuaFilterCapability(async () => new TextEncoder().encode(
    'function Str(el) el.text = string.upper(el.text); return el end'
  ));
  const document: Document = { metadata: {}, resources: [], blocks: [{ t: "Para", c: [{ t: "Str", c: "Hello" }] }] };
  const filtered = await filter.apply(document, { kind: "lua", path: "filter.lua" },
    { to: "html", checkpoint() {}, charge() {}, bound() {}, async cooperate() {} });
  expect(filtered.blocks).toEqual([{ t: "Para", c: [{ t: "Str", c: "HELLO" }] }]);
});

it("runs composed Sips, Shuf and Lua Pandoc public bundles in workerd without Node compatibility", async () => {
  const fsBuild = await build({
    entryPoints: [publishedEntry("@poe-platform/safe-fs", "./core", "workerd")],
    bundle: true, platform: "browser", format: "cjs", write: false,
  });
  // Recorded 1 × 1 red RGBA PNG.
  const png = [137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,0,0,0,1,0,0,0,1,8,6,0,0,0,31,21,196,137,0,0,0,13,73,68,65,84,120,156,99,252,207,192,240,31,0,5,5,2,0,128,150,227,194,0,0,0,0,73,69,78,68,174,66,96,130];
  const runtime = new Miniflare({
    compatibilityDate: "2026-07-01", cf: false,
    ...workerdBundle(published, `
      const fs = (() => { const module = { exports: {} }; ${fsBuild.outputFiles[0]!.text}; return module.exports; })();
      const pandoc = api;
      export default { async fetch() {
        const nativeFs = fs.createMemoryFuseFileSystem();
        const encoder = new TextEncoder();
        const outputs = [];
        const execute = async (command, args) => {
          let stdout = "", stderr = "";
          const result = await command.execute({command: command.name, args, cwd: "/", env: {}, fs: nativeFs,
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
            stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
          });
          outputs.push({exitCode: result.exitCode, stdout, stderr});
          if (result.exitCode) throw new Error(stderr);
        };
        await fs.writeFuseFile(nativeFs, "/image.png", Uint8Array.from(${JSON.stringify(png)}));
        await execute(pandoc.createSipsCommand(), ["-s", "description", "shared-vfs", "/image.png", "-o", "/copy.png"]);
        await execute(pandoc.createSipsCommand(), ["-g", "description", "/copy.png"]);
        await fs.writeFuseFile(nativeFs, "/words", encoder.encode("hello\\nworld\\n"));
        await execute(pandoc.createShufCommand(), ["/words", "-o", "/words.md"]);
        await fs.writeFuseFile(nativeFs, "/filter.lua", encoder.encode("function Str(el) el.text = string.upper(el.text); return el end"));
        await execute(pandoc.createPandocCommand(), ["-f", "commonmark", "-t", "html", "-L", "/filter.lua", "/words.md"]);
        return Response.json(outputs);
      } };
    `),
  });
  try {
    const composedResponse = await runtime.dispatchFetch("https://pandoc.test/composed");
    const composedText = await composedResponse.text();
    expect(composedResponse.status, composedText).toBe(200);
    const composed = JSON.parse(composedText) as {exitCode: number; stdout: string; stderr: string}[];
    expect(composed.every(result => result.exitCode === 0 && result.stderr === "")).toBe(true);
    expect(composed[1]!.stdout).toContain("description: shared-vfs");
    expect(composed[3]!.stdout).toMatch(/^<p>(HELLO\nWORLD|WORLD\nHELLO)<\/p>\n$/);
  } finally {
    await runtime.dispose();
  }
});

it("uses caller-supplied R2 pages and cleans them on success, failure and cancellation", async () => {
  const fixture = await build({
    stdin: {resolveDir: root, contents: `export * from ${JSON.stringify(publishedEntry("@poe-platform/safe-fs", "./core", "workerd"))}; export {createR2PagedFixture} from "./scripts/pandoc-r2-storage.fixture.mjs";`},
    bundle: true, platform: "browser", format: "cjs", write: false,
  });
  const runtime = new Miniflare({
    compatibilityDate: "2026-07-01", cf: false, r2Buckets: ["PAGES"],
    ...workerdBundle(published, `
      const fixture = (() => {const module = {exports: {}}; ${fixture.outputFiles[0]!.text}; return module.exports;})();
      const pandoc = api;
      export default {async fetch(request, env) {
        const mode = new URL(request.url).pathname.slice(1);
        if (!["success", "failure", "cancel"].includes(mode))
          throw new Error("Unknown R2 conversion scenario");
        const namespace = fixture.createMemoryFuseFileSystem();
        await fixture.mkdirFusePath(namespace, "/spill");
        const {fs, events} = fixture.createR2PagedFixture(namespace, env.PAGES);
        const controller = new AbortController();
        let length = 0, hash = 2166136261, largest = 0, closed = 0, aborted = 0, error;
        try {
          await pandoc.convertToOutput([{chunks: (async function* () {
            yield new TextEncoder().encode("header\\n");
            for (let index = 0; index < 8; index++) yield new Uint8Array(8192).fill(120);
          })()}], {from: "csv", to: "html"}, {
            signal: controller.signal, workingFiles: {fs, directory: "/spill", cacheBytes: 16384},
            output: {async write(bytes) {
              if (mode === "failure") throw new Error("destination unavailable");
              if (mode === "cancel") controller.abort();
              length += bytes.length; largest = Math.max(largest, bytes.length);
              for (const byte of bytes) hash = Math.imul(hash ^ byte, 16777619) >>> 0;
            }, async close() {closed++;}, async abort() {aborted++;}}
          });
        } catch (caught) {error = {message: caught.message, code: caught.code};}
        return Response.json({length, hash, largest, closed, aborted, error, events,
          remaining: (await env.PAGES.list({limit: 1})).objects.length, namespace: await fixture.readFuseDirectory(namespace, "/spill")});
      }};
    `),
  });
  try {
    const expected = new TextEncoder().encode('<table>\n<thead>\n<tr>\n<th>header</th>\n</tr>\n</thead>\n<tbody>\n<tr>\n<td>' + "x".repeat(65536) + '</td>\n</tr>\n</tbody>\n</table>\n');
    let hash = 2166136261;
    for (const byte of expected) hash = Math.imul(hash ^ byte, 16777619) >>> 0;
    for (const mode of ["success", "failure", "cancel"]) {
      const response = await runtime.dispatchFetch("https://pandoc.test/" + mode);
      const text = await response.text();
      expect(response.status, text).toBe(200);
      const result = JSON.parse(text);
      expect(result).toMatchObject({remaining: 0, namespace: [], events: {largestTransfer: 16384}});
      expect(result.events.opened).toBeGreaterThan(0);
      expect(result.events.closed).toBe(result.events.opened);
      expect(result.events.reads).toBeGreaterThan(0);
      expect(result.events.writes).toBeGreaterThan(0);
      expect(result.largest).toBeLessThanOrEqual(16384);
      if (mode === "success") {
        expect(result.error).toBeUndefined();
        expect(result).toMatchObject({length: expected.length, hash, closed: 1, aborted: 0});
      }
      else {
        expect(result).toMatchObject({closed: 0, aborted: 1});
        expect(result.length).toBeLessThan(expected.length);
        if (mode === "cancel") expect(result.error).toMatchObject({code: "E_CANCELLED"});
        else expect(result.error).toMatchObject({code: "E_IO", message: "Capability failed"});
      }
    }
  } finally {await runtime.dispose();}
});
