import path from "node:path";
import {readFile} from "node:fs/promises";
import {encodePngImage} from "../packages/image-ast/src/codecs/png.js";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { build, type BuildResult } from "esbuild";
import { Miniflare } from "miniflare";
import { beforeAll, expect, it } from "vitest";
import { resolveBrowserShellBuild } from "./bundle-safe-bash.mjs";
import type { Document, FilterCapability } from "../packages/safe-bash-command-pandoc/src/types.js";
import { ExecutionContext } from "../packages/safe-bash-command-pandoc/src/execution.js";
import * as filesystem from "../packages/safe-fs/src/core.js";
import { wasmVmFixture } from "./wasm-vm.fixture.js";
import { workerdBundle } from "./workerd-bundle.fixture.js";

let result: BuildResult;
let script: string;
let published: BuildResult;
const wasm = wasmVmFixture();
beforeAll(async () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const options = resolveBrowserShellBuild(root);
  result = await build({
    ...options, entryPoints: undefined, splitting: false, sourcemap: false,
    external: options.external.filter((name: string) => name !== "#document-converter-wasm" && name !== "#checksum-wasm" && name !== "#byte-codec-wasm" && name !== "#ffmpeg-morphology-wasm" && name !== "#openssl-wasm" && name !== "#gpg-wasm" && name !== "#awk-wasm" && name !== "#numfmt-wasm" && name !== "#printf-wasm"),
    plugins: [...options.plugins, wasm.plugin],
    format: "cjs", logLevel: "silent",
    stdin: {
      contents: 'export * from "./src/commands/pandoc/index.js";',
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
    alias: {"poe-code/safe-fs/core": path.join(root, "packages/safe-fs/src/core.ts"),
      "@poe-platform/safe-fs/core": path.join(root, "packages/safe-fs/src/core.ts")},
    outdir: path.join(root, "out/pandoc-qualification"),
  });
  expect([...new Set(Object.values(published.metafile!.outputs).flatMap(output =>
    output.imports.filter(entry => entry.external).map(entry => entry.path)
  ))].sort()).toEqual([]);
});

it("uses prepared Pandoc adapters in the standalone browser shell build", async () => {
  const imports = Object.values(result.metafile!.outputs).flatMap(output => output.imports);
  expect([...new Set(imports.filter(entry => entry.external).map(entry => entry.path))]).toEqual(["poe-code/safe-fs/core"]);
  const module = { exports: {} as {
    createLuaFilterCapability: (load: () => Promise<Uint8Array>) => FilterCapability;
    createPandocCommand: () => { name: string };
  } };
  runInNewContext(script, {
    module, Uint8Array, TextEncoder, TextDecoder, AbortController, AbortSignal, wasmModules: wasm.wasmModules,
    require(name: string) {
      expect(name).toBe("poe-code/safe-fs/core");
      return filesystem;
    }
  }, { contextCodeGeneration: { strings: false, wasm: false } });
  expect(module.exports.createPandocCommand().name).toBe("pandoc");
  const filter = module.exports.createLuaFilterCapability(async () => new TextEncoder().encode(
    'function Str(el) el.text = string.upper(el.text); return el end'
  ));
  const document: Document = { metadata: {}, resources: [], blocks: [{ t: "Para", c: [{ t: "Str", c: "Hello" }] }] };
  const filtered = await filter.apply(document, { kind: "lua", path: "filter.lua" },
    Object.assign(new ExecutionContext("convert", {}), { to: "html" }));
  expect(filtered.blocks).toEqual([{ t: "Para", c: [{ t: "Str", c: "HELLO" }] }]);
});

it.each(["tables", "json-tables"])("runs composed Sips, Shuf and streamed Pandoc public bundles in workerd without Node compatibility (%s)", async tableScenario => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const fsBuild = await build({
    entryPoints: [path.join(root, "packages/safe-fs/src/core.ts")],
    bundle: true, platform: "browser", format: "cjs", write: false,
  });
  const png = encodePngImage({width: 1, height: 1, data: Uint8Array.of(255, 0, 0, 255), channels: 4, format: "png", space: "srgb", depth: "uchar", density: 72, hasAlpha: true});
  const runtime = new Miniflare({
    compatibilityDate: "2026-07-01", cf: false,
    ...workerdBundle(published, `
      const fs = (() => { const module = { exports: {} }; ${fsBuild.outputFiles[0]!.text}; return module.exports; })();
      const pandoc = api;
      export default { async fetch(request) {
        const scenario = new URL(request.url).pathname.slice(1);
        const nativeFs = fs.createMemoryFuseFileSystem();
        const encoder = new TextEncoder();
        await fs.writeFuseFile(nativeFs, "/input.md", encoder.encode("**portable**"));
        const scripts = {
          lua: 'assert(io == nil and os == nil and package == nil and require == nil and dofile == nil and loadfile == nil); local xs = {3, 1, 2}; table.sort(xs); assert(table.concat(xs) == "123"); function Str(el) el.text = string.upper(el.text); return el end',
          missing: undefined,
          host: 'return dofile("/etc/passwd")',
          syntax: 'function Str(',
          budget: 'while true do end',
        };
        if (scenario === "ranges") await fs.writeFuseFile(nativeFs, "/filter.lua", encoder.encode(scripts.lua));
        if (scripts[scenario]) await fs.writeFuseFile(nativeFs, "/filter.lua", encoder.encode(scripts[scenario]));
        if (scenario === "sdk") {
          await fs.writeFuseFile(nativeFs, "/filter.lua", encoder.encode("--" + " ".repeat(70000) + "\\n" + scripts.lua));
          const result = await pandoc.convert([{chunks: fs.readFuseFileStream(nativeFs, "/input.md", {chunkSize: 3})}], {
            from: "markdown", to: "html", filters: [{kind: "lua", path: "/filter.lua"}],
          }, {filters: pandoc.createLuaFilterCapability({readStream: (path, signal) => fs.readFuseFileStream(nativeFs, path, {signal, chunkSize: 131072})})});
          return Response.json({exitCode: 0, stdout: result.text, stderr: ""});
        }
        if (scenario === "cancel-lua") {
          const outcomes = [];
          for (const mode of ["sdk", "command"]) {
            const controller = new AbortController();
            let timer;
            let sourceClosed = false;
            await fs.writeFuseFile(nativeFs, "/filter.lua", encoder.encode("function Str(el) while true do end end"));
            const readStream = async function* (path, options) {
              try {yield* fs.readFuseFileStream(nativeFs, path, options);}
              finally {if (path === "/filter.lua") {sourceClosed = true; timer = setTimeout(() => controller.abort(), 0);}}
            };
            try {
              if (mode === "sdk") {
                try {
                  await pandoc.convert([{bytes: encoder.encode("hello")}], {
                    from: "markdown", to: "html", filters: [{kind: "lua", path: "/filter.lua"}],
                  }, {signal: controller.signal, limits: {work: 100000},
                    filters: pandoc.createLuaFilterCapability({readStream: (path, signal) => readStream(path, {signal})})});
                  outcomes.push({mode, code: "unexpected-success"});
                } catch (error) {outcomes.push({mode, code: error.code, sourceClosed});}
              } else {
                let stdout = "", stderr = "";
                const filter = await nativeFs.lookup(nativeFs.root, encoder.encode("filter.lua"));
                const supplied = new Proxy(nativeFs, {get(target, key) {
                  if (key === "release") return async (ino, fh) => {
                    await target.release(ino, fh);
                    if (ino === filter.ino) {sourceClosed = true; timer = setTimeout(() => controller.abort(), 0);}
                  };
                  const value = Reflect.get(target, key, target);
                  return typeof value === "function" ? value.bind(target) : value;
                }});
                // Allow retained VM initialization to reach the source-close timer.
                // The separate budget scenario still verifies work-limit rejection.
                const result = await pandoc.createPandocCommand({limits: {work: 10000000}}).execute({
                  command: "pandoc", args: ["-f", "markdown", "-t", "html", "-L", "/filter.lua", "/input.md"],
                  cwd: "/", env: {}, fs: supplied, signal: controller.signal,
                  stdin: (async function* () {})(),
                  stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
                  stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
                }).then(result => ({exitCode: result.exitCode}), error => ({aborted: error === controller.signal.reason, name: error.name}));
                await nativeFs.forget(filter.ino, 1);
                outcomes.push({mode, ...result, stdout, stderr, sourceClosed});
              }
            } finally {clearTimeout(timer);}
          }
          return Response.json(outcomes);
        }
        if (scenario === "json-numbers") {
          const attr = ["", [], []];
          const document = {"pandoc-api-version": [1, 23, 1, 2], meta: {}, blocks: [{t: "Table", c: [
            attr, [null, []], [[{t: "AlignDefault"}, {t: "ColWidth", c: 0.1}]], [attr, []], [], [attr, []]
          ]}]};
          const serialized = JSON.stringify(document);
          const convert = numeric => pandoc.convert([{bytes: encoder.encode(serialized.replace('"c":0.1', '"c":' + numeric))}], {from: "json", to: "json"}, {});
          const result = await convert("0.1" + "0".repeat(1500));
          let rejected;
          try {await convert("0." + "9".repeat(1500));}
          catch (error) {rejected = {code: error.code, message: error.message};}
          return Response.json({width: JSON.parse(result.text).blocks[0].c[2][0][1].c, rejected});
        }
        if (scenario === "composed") {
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
          await fs.writeFuseFile(nativeFs, "/image.png", Uint8Array.from(${JSON.stringify([...png])}));
          await execute(pandoc.createSipsCommand(), ["-s", "description", "shared-vfs", "/image.png", "-o", "/copy.png"]);
          await execute(pandoc.createSipsCommand(), ["-g", "description", "/copy.png"]);
          await fs.writeFuseFile(nativeFs, "/words", encoder.encode("hello\\nworld\\n"));
          await execute(pandoc.createShufCommand(), ["/words", "-o", "/words.md"]);
          await fs.writeFuseFile(nativeFs, "/filter.lua", encoder.encode(scripts.lua));
          await execute(pandoc.createPandocCommand(), ["-f", "commonmark", "-t", "html", "-L", "/filter.lua", "/words.md"]);
          return Response.json(outputs);
        }
        if (scenario === "tables" || scenario === "json-tables") {
          const target = scenario === "json-tables" ? "json" : "html";
          await fs.mkdirFusePath(nativeFs, "/spill");
          await fs.writeFuseFile(nativeFs, "/table.csv", encoder.encode("header\\n" + "x".repeat(1100000)));
          const results = [];
          for (const mode of ["sdk", "command", "sdk-file", "command-file", "standalone-file"]) {
            let opened = 0, bytesWritten = 0, largestWrite = 0, hash = 2166136261, stderr = "";
            const supplied = new Proxy(nativeFs, {get(target, key) {
              if (key === "read") return (ino, fh, offset, size, controls) => {
                if (size > 65536) throw new Error("Unbounded table read");
                return target.read(ino, fh, offset, size, controls);
              };
              if (key === "publish") return async (parent, name, source, options) => {
                if (parent !== target.root || new TextDecoder().decode(name) !== "result.html" || options.expected !== null) throw new Error("Unexpected file publication");
                for await (const bytes of source) await output.write(bytes);
                const entry = await target.createAnonymous(parent, 0o600);
                await target.release(entry.ino, entry.fh);
                return {...entry, attr: {...entry.attr, size: BigInt(bytesWritten)}};
              };
              if (key === "createAnonymous") return async (parent, mode, options) => {
                if (new TextDecoder().decode((await target.getpath(parent)).bytes()) !== "/spill") throw new Error("Backing storage escaped the supplied directory");
                opened++;
                return target.createAnonymous(parent, mode, options);
              };
              const value = Reflect.get(target, key, target);
              return typeof value === "function" ? value.bind(target) : value;
            }});
            const output = {async write(bytes) {
              bytesWritten += bytes.length;
              largestWrite = Math.max(largestWrite, bytes.length);
              for (const byte of bytes) hash = Math.imul(hash ^ byte, 16777619) >>> 0;
            }, async close() {}, async abort() {}};
            let exitCode = 0;
            const sink = mode === "sdk-file" ? pandoc.createFileOutput(supplied, "/result.html", {
              expected: null, parent: supplied.root, maxBytes: Infinity
            }) : output;
            if (mode === "sdk" || mode === "sdk-file") await pandoc.convertToOutput([{chunks: fs.readFuseFileStream(nativeFs, "/table.csv", {chunkSize: 16384})}],
              {from: "csv", to: target}, {limits: {outputBytes: 1200000, tableRows: 2, tableColumns: 1, tableCells: 2, tableFieldText: 1100000}, workingFiles: {fs: supplied, directory: "/spill", cacheBytes: 16384}, output: sink});
            else if (mode === "standalone-file") {
              const parent = supplied.root;
              const result = await pandoc.createStandalonePandocCommand({
                limits: {outputBytes: 1200000, tableRows: 2, tableColumns: 1, tableCells: 2, tableFieldText: 1100000},
                workingFiles: {fs: supplied, directory: "/spill", cacheBytes: 16384}
              }).execute({
                args: ["-f", "csv", "-t", target, "/table.csv", "-o", "/result.html"],
                fs: supplied, cwd: "/", signal: new AbortController().signal,
                createOutput: (path, signal) => pandoc.createFileOutput(supplied, path, {expected: null, parent, maxBytes: Infinity, signal}),
                stdin: (async function* () {})(), stdout: output,
                stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
              });
              exitCode = result.exitCode;
            } else {
              const result = await pandoc.createPandocCommand({limits: {outputBytes: 1200000, tableRows: 2, tableColumns: 1, tableCells: 2, tableFieldText: 1100000}}).execute({
                command: "pandoc", args: ["-f", "csv", "-t", target, "/table.csv", ...(mode === "command-file" ? ["-o", "/result.html"] : [])],
                fs: supplied, cwd: "/", env: {TMPDIR: "/spill"}, signal: new AbortController().signal,
                stdin: (async function* () {})(), stdout: output,
                stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
              });
              exitCode = result.exitCode;
            }
            results.push({mode, opened, bytesWritten, largestWrite, hash, exitCode, stderr, remaining: await fs.readFuseDirectory(nativeFs, "/spill")});
          }
          return Response.json(results);
        }
        let stdout = "", stderr = "";
        const command = pandoc.createPandocCommand(scenario === "budget" ? {limits: {work: 10000}} : {});
        const outcome = await command.execute({
          command: "pandoc", args: ["-f", "markdown", "-t", "html", ...(scenario ? ["--lua-filter", "/filter.lua", "/input.md"] : [])], cwd: "/", env: {},
          fs: scenario === "ranges" ? new Proxy(nativeFs, {get(target, key) {
            if (key === "read") return (ino, fh, offset, size, controls) => {
              if (size > 65536) throw new Error("Unbounded file read");
              return target.read(ino, fh, offset, size, controls);
            };
            const value = Reflect.get(target, key, target);
            return typeof value === "function" ? value.bind(target) : value;
          }}) : nativeFs, signal: new AbortController().signal,
          stdin: (async function* () { yield new TextEncoder().encode("**portable**"); })(),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        return Response.json({ exitCode: outcome.exitCode, stdout, stderr });
      } };
    `),
  });
  try {
    if (tableScenario === "tables") {
      const response = await runtime.dispatchFetch("https://pandoc.test");
      expect(response.status, response.status === 200 ? undefined : await response.clone().text()).toBe(200);
      expect(await response.json()).toEqual({ exitCode: 0, stdout: "<p><strong>portable</strong></p>\n", stderr: "" });
      const numbers = await runtime.dispatchFetch("https://pandoc.test/json-numbers");
      expect(numbers.status).toBe(200);
      expect(await numbers.json()).toEqual({width: 0.1, rejected: {code: "E_AST", message: "Number exceeds exact integer range or is rounded"}});
      const cancelled = await runtime.dispatchFetch("https://pandoc.test/cancel-lua");
      const cancelledText = await cancelled.text();
      expect(cancelled.status, cancelledText).toBe(200);
      expect(JSON.parse(cancelledText)).toEqual([
        {mode: "sdk", code: "E_CANCELLED", sourceClosed: true},
        {mode: "command", aborted: true, name: "AbortError", stdout: "", stderr: "", sourceClosed: true}
      ]);
      for (const scenario of ["lua", "sdk", "ranges"]) {
        const filtered = await runtime.dispatchFetch("https://pandoc.test/" + scenario);
        expect(await filtered.json()).toEqual({exitCode: 0, stdout: "<p><strong>PORTABLE</strong></p>\n", stderr: ""});
      }
    }
    const scenario = tableScenario;
    const tablesResponse = await runtime.dispatchFetch("https://pandoc.test/" + scenario);
    const tablesText = await tablesResponse.text();
    expect(tablesResponse.status, tablesText).toBe(200);
    const expectedTable = new TextEncoder().encode('<table>\n<thead>\n<tr>\n<th>header</th>\n</tr>\n</thead>\n<tbody>\n<tr>\n<td>' + "x".repeat(1100000) + '</td>\n</tr>\n</tbody>\n</table>\n');
    const attr = ["", [], []];
    const row = (text: string) => [attr, [[attr, {t: "AlignDefault"}, 1, 1, [{t: "Plain", c: [{t: "Str", c: text}]}]]]];
    const expectedJson = new TextEncoder().encode(JSON.stringify({"pandoc-api-version": [1, 23, 1, 2], meta: {}, blocks: [
      {t: "Table", c: [attr, [null, []], [[{t: "AlignDefault"}, {t: "ColWidthDefault"}]], [attr, [row("header")]], [[attr, 0, [], [row("x".repeat(1100000))]]], [attr, []]]}
    ]}) + "\n");
    const expectedBytes = scenario === "tables" ? expectedTable : expectedJson;
    let expectedHash = 2166136261;
    for (const byte of expectedBytes) expectedHash = Math.imul(expectedHash ^ byte, 16777619) >>> 0;
    const tables = JSON.parse(tablesText) as {mode: string; opened: number; bytesWritten: number; largestWrite: number; hash: number; exitCode: number; stderr: string; remaining: unknown[]}[];
    expect(tables.map(table => table.mode)).toEqual(["sdk", "command", "sdk-file", "command-file", "standalone-file"]);
    for (const table of tables) {
      expect(table).toMatchObject({bytesWritten: expectedBytes.length, hash: expectedHash, exitCode: 0, stderr: "", remaining: []});
      expect(table.opened).toBeGreaterThan(0);
      expect(table.largestWrite).toBeLessThanOrEqual(16384);
    }
    if (tableScenario === "tables") {
      const composedResponse = await runtime.dispatchFetch("https://pandoc.test/composed");
      const composedText = await composedResponse.text();
      expect(composedResponse.status, composedText).toBe(200);
      const composed = JSON.parse(composedText) as {exitCode: number; stdout: string; stderr: string}[];
      expect(composed.every(result => result.exitCode === 0 && result.stderr === "")).toBe(true);
      expect(composed[1]!.stdout).toContain("description: shared-vfs");
      expect(composed[3]!.stdout).toMatch(/^<p>(HELLO\nWORLD|WORLD\nHELLO)<\/p>\n$/);
      for (const [scenario, code, status] of [["host", "E_AST", 4], ["syntax", "E_AST", 4], ["missing", "E_IO", 9], ["budget", "E_LIMIT", 7]]) {
        const failed = await runtime.dispatchFetch("https://pandoc.test/" + scenario);
        expect(await failed.json()).toEqual({exitCode: status, stdout: "", stderr: expect.stringContaining(code)});
      }
    }
  } finally {
    await runtime.dispose();
  }
}, 120_000);

it.each([["csv", "html"], ["csv", "json"], ["json", "json"]])("uses caller-supplied R2 pages and cleans them on success, failure and cancellation (%s to %s)", async (from, target) => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const fixture = await build({
    stdin: {resolveDir: root, contents: 'export * from "./packages/safe-fs/src/core.js"; export {createR2PagedFixture} from "./scripts/pandoc-r2-storage.fixture.mjs";'},
    bundle: true, platform: "browser", format: "cjs", write: false,
  });
  const runtime = new Miniflare({
    compatibilityDate: "2026-07-01", cf: false, r2Buckets: ["PAGES"],
    ...workerdBundle(published, `
      const fixture = (() => {const module = {exports: {}}; ${fixture.outputFiles[0]!.text}; return module.exports;})();
      const pandoc = api;
      export default {async fetch(request, env) {
        const mode = new URL(request.url).pathname.slice(1);
        const namespace = fixture.createMemoryFuseFileSystem();
        await fixture.mkdirFusePath(namespace, "/spill");
        const {fs, events} = fixture.createR2PagedFixture(namespace, env.PAGES);
        const controller = new AbortController();
        let length = 0, hash = 2166136261, largest = 0, closed = 0, aborted = 0, error;
        try {
          await pandoc.convertToOutput([{chunks: (async function* () {
            const json = ${JSON.stringify(from)} === "json";
            yield new TextEncoder().encode(json
              ? '{"blocks":[{"c":[{"c":"'
              : "header\\n");
            for (let index = 0; index < 8; index++) yield new Uint8Array(8192).fill(120);
            if (json) yield new TextEncoder().encode('","t":"Str"}],"t":"Para"}],"meta":{"10":{"t":"MetaBool","c":true},"2":{"t":"MetaString","c":"two"}},"pandoc-api-version":[1e0,23,1,2]}');
          })()}], {from: ${JSON.stringify(from)}, to: ${JSON.stringify(target)}}, {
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
    const attr = ["", [], []];
    const row = (text: string) => [attr, [[attr, {t: "AlignDefault"}, 1, 1, [{t: "Plain", c: [{t: "Str", c: text}]}]]]];
    const payload = "x".repeat(65536);
    const expected = new TextEncoder().encode(from === "json"
      ? JSON.stringify({"pandoc-api-version": [1, 23, 1, 2], meta: {"2": {t: "MetaString", c: "two"}, "10": {t: "MetaBool", c: true}}, blocks: [{c: [{c: payload, t: "Str"}], t: "Para"}]}) + "\n"
      : target === "html"
      ? '<table>\n<thead>\n<tr>\n<th>header</th>\n</tr>\n</thead>\n<tbody>\n<tr>\n<td>' + payload + '</td>\n</tr>\n</tbody>\n</table>\n'
      : JSON.stringify({"pandoc-api-version": [1, 23, 1, 2], meta: {}, blocks: [
        {t: "Table", c: [attr, [null, []], [[{t: "AlignDefault"}, {t: "ColWidthDefault"}]], [attr, [row("header")]], [[attr, 0, [], [row(payload)]]], [attr, []]]}
      ]}) + "\n");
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
}, 120_000);
