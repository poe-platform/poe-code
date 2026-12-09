import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createBytePipe, createCommandArguments, type CommandContext, type CommandDefinition } from "safe-bash-contracts";
import { createIdCommand } from "./index.js";

function context(args: string[] = []): CommandContext {
  return { command: "id", args: createCommandArguments(args).args, cwd: "/", env: { UID: "1000" },
    fs: createMemoryFuseFileSystem(), stdin: createBytePipe().readable,
    stdout: createBytePipe().writable, stderr: createBytePipe().writable, signal: new AbortController().signal };
}
async function run(command: CommandDefinition, ctx: CommandContext) {
  let stdout = "", stderr = "";
  const result = await command.execute({ ...ctx,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
  return { ...result, stdout, stderr };
}
test("oversized identity files fail with a diagnostic", async () => {
  for (const path of ['/etc/passwd', '/etc/group']) {
    const ctx = context();
    await mkdirFusePath(ctx.fs, "/etc", { recursive: true });
    await writeFuseFile(ctx.fs, path, new TextEncoder().encode("oversized"));
    const result = await run(createIdCommand({ limits: { maxPasswdBytes: 2 } }), ctx);
    assert.equal(result.exitCode, 1, path);
    assert.match(result.stderr, /size limit/);
    assert.equal(result.stdout, "");
  }
});
test("read failures preserve cancellation and unexpected errors", async () => {
  for (const path of ['/etc/passwd', '/etc/group']) {
    for (const error of [new DOMException("cancelled", "AbortError"), Object.assign(new Error("budget"), { name: "BudgetExceededError" })]) {
      const ctx = context();
      await mkdirFusePath(ctx.fs, "/etc", { recursive: true });
      await writeFuseFile(ctx.fs, path, new TextEncoder().encode("record"));
      const fs = { ...ctx.fs, async read() { throw error; } };
      await assert.rejects(run(createIdCommand(), { ...ctx, fs }), value => value === error);
    }
  }
});

test("abort during a completed read remains observable", async () => {
  const ctx = context();
  const controller = new AbortController();
  await mkdirFusePath(ctx.fs, "/etc", { recursive: true });
  await writeFuseFile(ctx.fs, "/etc/passwd", new TextEncoder().encode("record"));
  const fs = { ...ctx.fs, async read() {
    controller.abort();
    return new Uint8Array();
  } };
  await assert.rejects(run(createIdCommand(), { ...ctx, fs, signal: controller.signal }), { name: "AbortError" });
});
