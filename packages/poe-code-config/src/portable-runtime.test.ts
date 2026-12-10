import { build } from "esbuild";
import { runInNewContext } from "node:vm";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

it("resolves host configuration without Node or filesystem access", async () => {
  const source = (path: string) => fileURLToPath(new URL(path, import.meta.url));
  const bundle = await build({
    entryPoints: [source("./runtime.ts")],
    bundle: true,
    write: false,
    platform: "browser",
    conditions: ["workerd"],
    format: "iife",
    globalName: "runtime",
    logLevel: "silent",
    alias: { "#config-filesystem": source("./default-filesystem.workerd.ts") }
  });
  const runtime = runInNewContext(`${bundle.outputFiles[0].text}; runtime`, {
    TextEncoder,
    TextDecoder,
    Error,
    Uint8Array,
    AbortController,
    AbortSignal
  });
  expect(await runtime.resolveRuntime({
    cwd: "/repo",
    config: { runtime: runtime.parseRuntime(undefined) }
  })).toMatchObject({ runner: "host", runtime: { type: "host" } });
  expect(() => runtime.parseRuntime({ type: "docker" })).toThrow('runtime.type: expected "host".');
});
