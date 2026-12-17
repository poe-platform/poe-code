import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createBytePipe, createCommandArguments, type CommandContext, type CommandDefinition } from "safe-bash-contracts";
import { createWhoamiCommand } from "./index.js";

function context(args: string[] = []): CommandContext {
  return { command: "whoami", args: createCommandArguments(args).args, cwd: "/", env: { UID: "1000" },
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
  for (const path of ['/etc/passwd']) {
    const ctx = context();
    await mkdirFusePath(ctx.fs, "/etc", { recursive: true });
    await writeFuseFile(ctx.fs, path, new TextEncoder().encode("oversized"));
    const result = await run(createWhoamiCommand({ limits: { maxPasswdBytes: 2 } }), ctx);
    assert.equal(result.exitCode, 1, path);
    assert.match(result.stderr, /size limit/);
    assert.equal(result.stdout, "");
  }
});
test("read failures preserve cancellation and unexpected errors", async () => {
  for (const error of [new DOMException("cancelled", "AbortError"), Object.assign(new Error("budget"), { name: "BudgetExceededError" })]) {
    const ctx = context();
    const fs = { ...ctx.fs, lookup: async () => { throw error; } };
    await assert.rejects(run(createWhoamiCommand(), { ...ctx, fs }), value => value === error);
  }
});

test("abort during a completed read remains observable", async () => {
  const ctx = context();
  const controller = new AbortController();
  await mkdirFusePath(ctx.fs, "/etc");
  await writeFuseFile(ctx.fs, "/etc/passwd", new TextEncoder().encode("user:x:1000:1000"));
  const fs = { ...ctx.fs, async read() {
    controller.abort();
    return new Uint8Array();
  } };
  await assert.rejects(run(createWhoamiCommand(), { ...ctx, fs, signal: controller.signal }), { name: "AbortError" });
});

// GNU coreutils 9.7 reports an unresolved effective UID instead of using USER.
test("unknown effective UIDs fail even when fallback names are available", async () => {
  for (const passwd of [undefined, "other:x:1000:1000::/:/bin/sh\n"]) {
    for (const env of [{ EUID: "12345" }, { EUID: "12345", USER: "wrong" }, { UID: "12345", WHOAMI: "wrong", LOGNAME: "wrong" }]) {
      const ctx = { ...context(), env };
      if (passwd !== undefined) {
        await mkdirFusePath(ctx.fs, "/etc");
        await writeFuseFile(ctx.fs, "/etc/passwd", new TextEncoder().encode(passwd));
      }
      assert.deepEqual(await run(createWhoamiCommand(), ctx), {
        exitCode: 1,
        stdout: "",
        stderr: "whoami: cannot find name for user ID 12345\n",
      });
    }
  }
  for (const options of [{ euid: 12345 }, { uid: 12345, user: "wrong" }]) {
    assert.deepEqual(await run(createWhoamiCommand(options), context()), {
      exitCode: 1,
      stdout: "",
      stderr: "whoami: cannot find name for user ID 12345\n",
    });
  }
});

test("effective UID resolves from virtual passwd before fallback names", async () => {
  const ctx = { ...context(), env: { EUID: "12345", UID: "1000", USER: "wrong" } };
  await mkdirFusePath(ctx.fs, "/etc");
  await writeFuseFile(ctx.fs, "/etc/passwd", new TextEncoder().encode("other:x:1000:1000::/:/bin/sh\nalice:x:12345:12345::/:/bin/sh\n"));
  assert.deepEqual(await run(createWhoamiCommand(), ctx), {
    exitCode: 0, stdout: "alice\n", stderr: "",
  });
});
