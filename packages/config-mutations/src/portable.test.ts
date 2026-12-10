import { build } from "esbuild";
import { createFs, readText, readTree } from "../../../tests/helpers/config-filesystem.js";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { runInNewContext } from "node:vm";
import { fileURLToPath } from "node:url";
import { describe, expect, it, onTestFinished } from "vitest";

async function loadPortableRuntime(entry = "./index.ts") {
  const result = await build({
    entryPoints: [fileURLToPath(new URL(entry, import.meta.url))],
    bundle: true,
    write: false,
    platform: "browser",
    conditions: ["workerd"],
    format: "iife",
    globalName: "runtime",
    logLevel: "silent",
    alias: {
      "@poe-code/safe-fs/contracts": fileURLToPath(
        new URL("../../safe-fs/src/contracts/index.ts", import.meta.url)
      ),
      "toolcraft-design/components/template": fileURLToPath(
        new URL("../../toolcraft-design/src/components/template.ts", import.meta.url)
      ),
      "@poe-code/frontmatter": fileURLToPath(
        new URL("../../frontmatter/src/index.ts", import.meta.url)
      ),
      "@poe-code/user-error": fileURLToPath(
        new URL("../../user-error/src/index.ts", import.meta.url)
      )
    }
  });
  return runInNewContext(`${result.outputFiles[0].text}; runtime`, {
    crypto: globalThis.crypto,
    Error,
    TextEncoder,
    TextDecoder,
    Uint8Array,
    ArrayBuffer,
    AbortController,
    AbortSignal,
    setTimeout,
    clearTimeout
  });
}

describe("portable config mutations", () => {
  it("merges and atomically publishes a config without Node globals or built-ins", async () => {
    const runtime = await loadPortableRuntime();
    const fs = await createFs({ "/home/agent/config.json": '{"existing":true}' });
    const result = await runtime.runMutations(
      [runtime.configMutation.merge({ target: "~/config.json", value: { added: "portable" } })],
      { fs, homeDir: "/home/agent" }
    );
    expect(result.changed).toBe(true);
    expect(JSON.parse(await readText(fs, "/home/agent/config.json"))).toEqual({
      existing: true,
      added: "portable"
    });
    expect(Object.keys(await readTree(fs))).toEqual(["/home/agent/config.json"]);
  });
});

it("reads and writes UTF-8 bytes through the portable testing filesystem", async () => {
  const runtime = await loadPortableRuntime("./testing/index.ts");
  const fs = await runtime.createMockFs({ "~/text": "héllo" });
  onTestFinished(() => fs.destroy());
  expect(new TextDecoder().decode(await readFuseFile(fs, "/home/test/text"))).toBe("héllo");
  const bytes = new TextEncoder().encode("!π!");
  await writeFuseFile(fs, "/home/test/text", bytes.subarray(1, bytes.length - 1));
  expect(await readText(fs, "/home/test/text")).toBe("π");
});
