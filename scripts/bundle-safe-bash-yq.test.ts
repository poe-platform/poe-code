import { createContext, runInContext, Script } from "node:vm";
import { build } from "esbuild";
import { beforeAll, expect, it } from "vitest";

import { packageRoot, publishedOptions } from "./safe-bash-published.fixture.js";
import { browserMedia } from "./fixtures/safe-packages-browser-media.js";

const programs = new Map<string, Script>();

for (const condition of ["browser", "workerd"]) {
  beforeAll(async () => {
    const consumer = await build({
      ...publishedOptions(condition),
      loader: { ".wasm": "binary" },
      conditions: [condition], format: "cjs",
      define: { "import.meta.url": JSON.stringify("https://portable.invalid/bundle.js") },
      stdin: { resolveDir: packageRoot, contents: `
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

    });
    programs.set(condition, new Script(`(function(){const module={exports:{}};${consumer.outputFiles![0]!.text};return module.exports;})()`));
  });
}

it.each(["browser", "workerd"])("runs public optional YQ staged writes without Node globals under %s", async condition => {
  const sandbox = createContext({ ...browserMedia, TextEncoder, TextDecoder, TypeError, Uint8Array, ArrayBuffer, TransformStream,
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
