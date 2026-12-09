import path from "node:path";
import { readFile } from "node:fs/promises";
import { createContext, runInContext, Script } from "node:vm";
import { build, type BuildResult } from "esbuild";
import { beforeAll, expect, it } from "vitest";
import { resolveBrowserShellBuild } from "./bundle-safe-bash.mjs";
import { selectConditionalTarget } from "./package-export-target.mjs";

const root = process.cwd();
const artifacts = new Map<string, string>();
const programs = new Map<string, Script>();
let published: BuildResult;

beforeAll(async () => {
  published = await build({ ...resolveBrowserShellBuild(root), sourcemap: false });
  for (const output of published.outputFiles!) {
    artifacts.set(output.path, output.path.endsWith(".wasm")
      ? `export default new WebAssembly.Module(Uint8Array.from(atob(${JSON.stringify(Buffer.from(output.contents).toString("base64"))}), byte => byte.charCodeAt(0)));`
      : output.text);
  }
}, 60_000);

for (const condition of ["browser", "workerd"]) {
  beforeAll(async () => {
    const manifest = JSON.parse(await readFile(path.join(root, "packages/safe-bash/package.json"), "utf8"));
    const consumer = await build({
      bundle: true, write: false, platform: "browser", target: "es2022",
      loader: { ".wasm": "binary" },
      conditions: [condition], format: "cjs",
      stdin: { resolveDir: root, contents: `
        import { Shell, structuredCommands } from "@poe-platform/safe-bash";
        import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-platform/safe-fs/core";
        import { yqCommands } from "@poe-platform/safe-bash/yq";
        export async function run() {
          const fs = createMemoryFuseFileSystem();
          await writeFuseFile(fs, "/input.yml", new TextEncoder().encode("a: 1\\n"));
          const shell = new Shell({ fs }).use(structuredCommands()).use(yqCommands());
          try {
            await writeFuseFile(fs, "/input.jsonl", new TextEncoder().encode('{"active":true,"id":1,"val":"α🌍"}\\n'));
            const jq = await shell.exec("jq -c 'select(.active) | {id, val}' /input.jsonl");
            const regex = await shell.exec(${JSON.stringify(`jq -cn '"xα" | gsub("x"; "🌍")'`)});
            const result = await shell.exec("yq -i '.a = 2' /input.yml");
            return { result, jq, regex, text: new TextDecoder().decode(await readFuseFile(fs, "/input.yml")),
              nodeGlobals: ["Buffer", "process", "require"].some(name => name in globalThis) };
          } finally { await shell.dispose(); await fs.destroy(); }
        }
      ` },
      plugins: [{
        name: "public-optional-yq",
        setup(builder) {
          builder.onResolve({ filter: /^@poe-platform\/safe-bash(?:\/yq)?$/ }, args => ({
            path: path.join(root, "packages/safe-bash", manifest.exports[args.path.endsWith("/yq") ? "./yq" : "."][condition]), namespace: "built-yq",
          }));
          builder.onResolve({ filter: /^(?:poe-code|@poe-platform)\/safe-fs\/core$/ }, () => ({ path: path.join(root, "packages/safe-fs/src/core.ts") }));
          builder.onResolve({ filter: /^#/, namespace: "built-yq" }, args => ({
            path: path.resolve(root, "packages/safe-bash", selectConditionalTarget(manifest.imports[args.path], new Set([condition, "import", "default"]))),
            namespace: "built-yq",
          }));
          builder.onResolve({ filter: /^\./, namespace: "built-yq" }, args => ({
            path: path.resolve(path.dirname(args.importer), args.path), namespace: "built-yq",
          }));
          builder.onResolve({ filter: /^[^./]/, namespace: "built-yq" }, args =>
            builder.resolve(args.path, { resolveDir: root, kind: args.kind }));
          builder.onLoad({ filter: /.*/, namespace: "built-yq" }, args => {
            const contents = artifacts.get(args.path);
            if (contents === undefined) throw new Error("Missing published YQ asset: " + args.path);
            return { contents, loader: "js", resolveDir: path.dirname(args.path) };
          });
        },
      }],
    });
    programs.set(condition, new Script(`(function(){const module={exports:{}};${consumer.outputFiles![0]!.text};return module.exports;})()`));
  });
}

it("ships the portable graph without bare private contract imports", () => {
  const imports = Object.values(published.metafile!.outputs).flatMap(output => output.imports);
  expect(imports.filter(item => item.external && item.path.startsWith("safe-bash-contracts"))).toEqual([]);
});

it.each(["browser", "workerd"])("runs public optional YQ staged writes without Node globals under %s", async condition => {
  const sandbox = createContext({ TextEncoder, TextDecoder, TypeError, Uint8Array, ArrayBuffer, TransformStream,
    ReadableStream, WritableStream, AbortController, AbortSignal, setTimeout, clearTimeout, queueMicrotask,
    crypto: globalThis.crypto, structuredClone, performance, URL, FormData, Blob, Response, Request, btoa, atob });
  expect(runInContext("typeof Buffer", sandbox)).toBe("undefined");
  const api = programs.get(condition)!.runInContext(sandbox);
  const result = await api.run();
  expect(result.result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
  expect(result.jq).toMatchObject({ exitCode: 0, stdout: '{"id":1,"val":"α🌍"}\n', stderr: "" });
  expect(result.regex).toMatchObject({ exitCode: 0, stdout: '"🌍α"\n', stderr: "" });
  expect(result.text).toBe("a: 2\n");
  expect(result.nodeGlobals).toBe(false);
  expect(runInContext("typeof Buffer", sandbox)).toBe("undefined");
});
