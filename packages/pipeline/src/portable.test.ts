import { createFs, readText } from "../../../tests/helpers/fuse-filesystem.js";
import { mkdirFusePath, writeFuseFile } from "@poe-platform/safe-fs/runtime-core";
import { build } from "esbuild";
import { runInNewContext } from "node:vm";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
it("runs a pipeline task and persists its status without Node", async () => {
  const bundled = await build({
    entryPoints: [fileURLToPath(new URL("./index.ts", import.meta.url))],
    bundle: true,
    write: false,
    platform: "browser",
    conditions: ["workerd"],
    format: "iife",
    globalName: "runtime",
    logLevel: "silent"
  });
  const runtime = runInNewContext(`${bundled.outputFiles[0].text}; runtime`, {
    TextEncoder,
    TextDecoder,
    Uint8Array,
    Error,
    crypto: globalThis.crypto,
    setTimeout,
    clearTimeout,
    AbortController
  });
  const fs = await createFs();
  await mkdirFusePath(fs, "/repo/plans", { recursive: true });
  await writeFuseFile(
    fs,
    "/repo/plans/review.md",
    new TextEncoder().encode(
      "kind: pipeline\nversion: 1\nsetup: null\nteardown: null\ntasks:\n  - id: review\n    title: Review\n    prompt: Review café.\n    status: open\n"
    )
  );
  const prompts: string[] = [];
  await runtime.runPipeline({
    cwd: "/repo",
    homeDir: "/home/user",
    plan: "plans/review.md",
    agent: "codex",
    fs,
    archive: false,
    runAgent: async (input: { prompt: string }) => {
      prompts.push(input.prompt);
      return { stdout: "done", stderr: "", exitCode: 0 };
    }
  });
  expect(prompts).toEqual(["Review café."]);
  expect(await readText(fs, "/repo/plans/review.md")).toContain("status: done");
});
it("simulates a pipeline without Node dependencies", async () => {
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL("./testing/simulation.ts", import.meta.url))],
    bundle: true,
    write: false,
    platform: "browser",
    conditions: ["workerd"],
    format: "iife",
    globalName: "runtime",
    logLevel: "silent"
  });
  const runtime = runInNewContext(`${bundle.outputFiles[0].text}; runtime`, {
    TextEncoder,
    TextDecoder,
    Uint8Array,
    Error,
    crypto: globalThis.crypto,
    setTimeout,
    clearTimeout,
    AbortController
  });
  const simulation = runtime.createPipelineSimulation({
    plan: {
      setup: null,
      teardown: null,
      tasks: [{ id: "review", title: "Review", prompt: "Review", status: "open" }]
    },
    turns: [runtime.successTurn()]
  });
  const result = await simulation.run();
  try {
    expect(result.prompts).toEqual(["Review"]);
  } finally {
    await result.fs.destroy();
  }
});
