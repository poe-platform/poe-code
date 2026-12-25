import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, FsError, type CommandContext } from "safe-bash-contracts";
import { expect, test } from "vitest";
import { createWdiffCommand } from "./index.js";

async function fixture(args: string[]) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/old", new TextEncoder().encode("a"));
  await writeFuseFile(fs, "/new", new TextEncoder().encode("b"));
  const stdout: number[] = [];
  const stderr: number[] = [];
  const context: CommandContext = {
    command: "wdiff", args: createCommandArguments(args).args,
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout.push(...bytes); } },
    stderr: { async write(bytes) { stderr.push(...bytes); } },
  };
  return { context, stdout, stderr };
}

test.each([
  ["absent", "new"], ["old", "absent"], ["-ds", "absent"], ["-s", "old", "absent"],
])("returns status 2 for missing input without comparison or statistics: %j", async (...args) => {
  const { context, stdout, stderr } = await fixture(args);
  expect(await createWdiffCommand().execute(context)).toEqual({ exitCode: 2 });
  expect(stdout).toEqual([]);
  expect(new TextDecoder().decode(Uint8Array.from(stderr))).toContain("wdiff: absent: ENOENT:");
});

test.each(["lookup", "openSnapshot", "read"] as const)("reports filesystem %s failures without partial output", async operation => {
  const { context, stdout, stderr } = await fixture(["old", "new"]);
  const error = new FsError(operation === "read" ? "EIO" : "EACCES");
  expect(await createWdiffCommand().execute({
    ...context, fs: { ...context.fs, [operation]: async () => { throw error; } },
  })).toEqual({ exitCode: 2 });
  expect(stdout).toEqual([]);
  expect(new TextDecoder().decode(Uint8Array.from(stderr))).toContain(`wdiff: old: ${error.message}`);
});

test("reports a stdin read failure after receiving bytes without partial output", async () => {
  const { context, stdout, stderr } = await fixture(["old", "-"]);
  const error = new FsError("EIO");
  expect(await createWdiffCommand().execute({
    ...context, stdin: (async function* () { yield Uint8Array.of(98); throw error; })(),
  })).toEqual({ exitCode: 2 });
  expect(stdout).toEqual([]);
  expect(new TextDecoder().decode(Uint8Array.from(stderr))).toBe(`wdiff: -: ${error.message}\n`);
});

test("preserves cancellation even when its reason is an input filesystem error", async () => {
  const { context, stdout, stderr } = await fixture(["-", "new"]);
  const controller = new AbortController();
  const reason = new FsError("EIO");
  await expect(createWdiffCommand().execute({
    ...context, signal: controller.signal,
    stdin: (async function* () { controller.abort(reason); yield Uint8Array.of(97); })(),
  })).rejects.toBe(reason);
  expect(stdout).toEqual([]);
  expect(stderr).toEqual([]);
});

test("preserves host budget failures without writing a diagnostic", async () => {
  const { context, stdout, stderr } = await fixture(["old", "new"]);
  const reason = new FsError("EIO", { message: "host budget exhausted" });
  await expect(createWdiffCommand().execute({
    ...context, inputBudget: { maxBytes: 10, check() { throw reason; } },
  })).rejects.toBe(reason);
  expect(stdout).toEqual([]);
  expect(stderr).toEqual([]);
});

test.each([new FsError("EFBIG"), new FsError("ENOMEM"), new FsError("ECANCELED"), new Error("unexpected")])(
  "preserves resource, cancellation, and unexpected failures: %s", async reason => {
    const { context, stdout, stderr } = await fixture(["old", "new"]);
    await expect(createWdiffCommand().execute({
      ...context, fs: { ...context.fs, read: async () => { throw reason; } },
    })).rejects.toBe(reason);
    expect(stdout).toEqual([]);
    expect(stderr).toEqual([]);
  },
);
