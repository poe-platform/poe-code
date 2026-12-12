import { build } from "esbuild";
import { createFs } from "../../../tests/helpers/fuse-filesystem.js";
import { readFuseDirectory } from "@poe-platform/safe-fs/runtime-core";
import { runInNewContext } from "node:vm";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

async function loadPortableRuntime() {
  const result = await build({
    entryPoints: [fileURLToPath(new URL("./index.ts", import.meta.url))],
    bundle: true,
    write: false,
    metafile: true,
    platform: "browser",
    conditions: ["workerd"],
    format: "iife",
    globalName: "runtime",
    logLevel: "silent"
  });
  expect(Object.keys(result.metafile.inputs).filter(
    input => input.startsWith("packages/") && !input.startsWith("packages/worktree/")
  )).toEqual([]);
  return runInNewContext(`${result.outputFiles[0].text}; runtime`, {
    crypto: globalThis.crypto,
    Error,
    Uint8Array,
    AbortController,
    AbortSignal,
    TextEncoder,
    TextDecoder,
    setTimeout
  });
}

describe("portable worktree registry", () => {
  it("updates a registry without Node globals or built-ins", async () => {
    const runtime = await loadPortableRuntime();
    const worktree = {
      name: "test", path: "/worktrees/test", branch: "test", baseBranch: "main",
      createdAt: new Date(0).toISOString(), source: "test", agent: "test", status: "active"
    };
    const fs = await createFs({ "/registry.yaml": JSON.stringify({ worktrees: [worktree] }) });
    await runtime.updateWorktreeEntry("/registry.yaml", "test", (entry: typeof worktree) => entry, { fs });
    expect(await runtime.readRegistry("/registry.yaml", fs)).toEqual({ worktrees: [worktree] });
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name))).toEqual(["registry.yaml"]);
  });
});
