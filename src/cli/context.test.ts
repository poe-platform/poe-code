import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { describe, it, expect, vi, onTestFinished } from "vitest";
import { createFs } from "../../packages/config-mutations/testing/native.js";
import { createCommandContextFactory } from "./context.js";
import { createLoggerFactory } from "./logger.js";
import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";
import type { CommandRunner } from "../utils/command-checks.js";

const runner: CommandRunner = async () => ({
  stdout: "",
  stderr: "",
  exitCode: 0
});

async function createHarness() {
  const logs: string[] = [];
  const loggerFactory = createLoggerFactory((message) => {
    logs.push(message);
  });
  const fs = await createFs();
  const factory = createCommandContextFactory({ fs });
  onTestFinished(() => factory.dispose());
  return {
    logs,
    factory,
    logger: loggerFactory.create(),
    feedbackLines: () => logs.filter((line) => line.includes("Problems?"))
  };
}

describe("dry run change reporting", () => {
  async function createDryHarness() {
    const logs: string[] = [];
    const loggerFactory = createLoggerFactory((message) => {
      logs.push(message);
    });
    const fs = await createFs();
    const factory = createCommandContextFactory({ fs });
  onTestFinished(() => factory.dispose());
    return {
      logs,
      fs,
      context: factory.create({ dryRun: true, logger: loggerFactory.create(), runner })
    };
  }

  it("reports no filesystem changes when every previewed operation is a no-op", async () => {
    const { logs, fs, context } = await createDryHarness();
    await mkdirFusePath(fs, "/home/test/.gemini", { recursive: true });
    await writeFuseFile(fs, "/home/test/.gemini/settings.json", new TextEncoder().encode("{}\n"));

    // Mirrors an agent whose config is already up to date: the manifest still
    // ensures the directory and rewrites identical content.
    await mkdirFusePath(context.fs, "/home/test/.gemini", { recursive: true });
    await writeFuseFile(context.fs, "/home/test/.gemini/settings.json", new TextEncoder().encode("{}\n"));
    context.flushDryRun({ emitIfEmpty: false });
    context.complete({ success: "Configured Gemini CLI.", dry: "Dry run: would configure Gemini CLI." });

    const output = logs.join("\n");
    expect(output).toContain("Dry run: would configure Gemini CLI.");
    expect(output).toContain("no filesystem changes");
  });

  it("does not claim no filesystem changes when a real change was previewed", async () => {
    const { logs, fs, context } = await createDryHarness();
    await mkdirFusePath(fs, "/home/test/.gemini", { recursive: true });
    await writeFuseFile(fs, "/home/test/.gemini/settings.json", new TextEncoder().encode("{}\n"));

    await mkdirFusePath(context.fs, "/home/test/.gemini", { recursive: true });
    await writeFuseFile(context.fs, "/home/test/.gemini/settings.json", new TextEncoder().encode('{"model":"new"}\n'));
    context.flushDryRun({ emitIfEmpty: false });
    context.complete({ success: "Configured Gemini CLI.", dry: "Dry run: would configure Gemini CLI." });

    const output = logs.join("\n");
    expect(output).toContain("# update");
    expect(output).not.toContain("no filesystem changes");
  });
});

describe("command context finalize", () => {
  it("emits the feedback footer once even when finalize is called repeatedly", async () => {
    const { factory, logger, feedbackLines } = await createHarness();
    const context = factory.create({ dryRun: false, logger, runner });

    context.finalize();
    context.finalize();
    context.finalize();

    expect(feedbackLines()).toHaveLength(1);
  });

  it("emits the feedback footer once across sub-operation contexts", async () => {
    const { factory, logger, feedbackLines } = await createHarness();

    factory.create({ dryRun: false, logger, runner }).finalize();
    factory.create({ dryRun: true, logger, runner }).finalize();
    factory.create({ dryRun: false, logger, runner }).finalize();

    expect(feedbackLines()).toHaveLength(1);
  });
});

it("disposes all preview cores while preserving the borrowed base", async () => {
  const fs = await createFs(), destroy = vi.spyOn(fs, "destroy");
  const factory = createCommandContextFactory({ fs });
  const logger = createLoggerFactory(() => {}).create();
  const first = factory.create({ dryRun: true, logger, runner });
  const second = factory.create({ dryRun: true, logger, runner });
  const real = factory.create({ dryRun: false, logger, runner });
  await factory.dispose();
  await expect(first.fs.getattr(first.fs.root)).rejects.toThrow();
  await expect(second.fs.getattr(second.fs.root)).rejects.toThrow();
  expect(real.fs).toBe(fs);
  expect(destroy).not.toHaveBeenCalled();
  await factory.dispose();
});
