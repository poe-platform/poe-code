import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createBytePipe, type CommandContext, type CommandDefinition } from "safe-bash-contracts";
import { bindFileOutputBudget } from "safe-bash-contracts/filesystem-output-budget";
import { createHostnameCommand } from "./index.js";

function context(): CommandContext {
  return {
    command: "hostname", args: [], cwd: "/", env: { UID: "1000" },
    fs: createMemoryFuseFileSystem(), stdin: createBytePipe().readable,
    stdout: createBytePipe().writable, stderr: createBytePipe().writable,
    signal: new AbortController().signal, registerCleanup() {},
  };
}

async function run(command: CommandDefinition, ctx: CommandContext) {
  let stdout = "", stderr = "";
  const result = await command.execute({ ...ctx,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

// GNU inetutils 2.5 gives display actions precedence over hostname setters.
for (const [flag, stdout] of [
  ["-s", "original\n"], ["-f", "original.example\n"], ["-d", "example\n"],
  ["-a", "original alias \n"], ["-i", "192.0.2.17\n"],
  ["-A", "original.example \n"], ["-I", "192.0.2.17 \n"],
] as const) {
  test(`${flag} with NAME or -F displays without changing identity or reserving output files`, async () => {
    const ctx = context();
    await mkdirFusePath(ctx.fs, "/etc");
    await writeFuseFile(ctx.fs, "/etc/hostname", new TextEncoder().encode("original.example\n"));
    await writeFuseFile(ctx.fs, "/etc/hosts", new TextEncoder().encode("192.0.2.17 original.example original alias\n"));
    await writeFuseFile(ctx.fs, "/name", new TextEncoder().encode("changed\n"));
    const operations = { mkdir: 0, write: 0, reserve: 0 };
    const fs = { ...ctx.fs,
      async mkdir(...args: Parameters<NonNullable<typeof ctx.fs.mkdir>>) { operations.mkdir++; return ctx.fs.mkdir!(...args); },
      async write(...args: Parameters<NonNullable<typeof ctx.fs.write>>) { operations.write++; return ctx.fs.write!(...args); },
    };
    bindFileOutputBudget(ctx, sink => { operations.reserve++; return sink; });
    const command = createHostnameCommand({ allowSet: true, ipAddress: "192.0.2.17" });
    for (const args of [[flag, "changed"], [flag, "-F", "/name"], ["--boot", flag, "changed"]]) {
      assert.deepEqual(await run(command, { ...ctx, fs, args }), { exitCode: 0, stdout, stderr: "" });
      assert.deepEqual(operations, { mkdir: 0, write: 0, reserve: 0 });
      assert.equal(new TextDecoder().decode(await readFuseFile(ctx.fs, "/etc/hostname")), "original.example\n");
      assert.equal((await run(command, { ...ctx, fs })).stdout, "original.example\n");
    }
    assert.deepEqual(await run(createHostnameCommand(), { ...ctx, fs, args: ["-s", "changed"] }), {
      exitCode: 0, stdout: "original\n", stderr: "",
    });
  });
}

test("display mode prevents boot from initializing an empty hostname", async () => {
  const ctx = context();
  await mkdirFusePath(ctx.fs, "/etc");
  await writeFuseFile(ctx.fs, "/etc/hostname", new Uint8Array());
  assert.deepEqual(await run(createHostnameCommand({ allowSet: true }), { ...ctx, args: ["-bs"] }), {
    exitCode: 0, stdout: "\n", stderr: "",
  });
  assert.equal((await readFuseFile(ctx.fs, "/etc/hostname")).length, 0);
  assert.equal((await run(createHostnameCommand(), ctx)).stdout, "\n");
});

test("NAME and -F still set the hostname without a display mode", async () => {
  const ctx = context();
  await writeFuseFile(ctx.fs, "/name", new TextEncoder().encode("from-file\n"));
  const command = createHostnameCommand({ allowSet: true });
  for (const [args, hostname] of [[["changed"], "changed"], [["-F", "/name"], "from-file"]] as const) {
    assert.deepEqual(await run(command, { ...ctx, args }), { exitCode: 0, stdout: "", stderr: "" });
    assert.equal((await run(command, ctx)).stdout, `${hostname}\n`);
    assert.equal(new TextDecoder().decode(await readFuseFile(ctx.fs, "/etc/hostname")), `${hostname}\n`);
  }
});

test("display with a setter operand retains admission, cancellation, and stdout backpressure", async () => {
  const ctx = context();
  await writeFuseFile(ctx.fs, "/name", new TextEncoder().encode("oversized\n"));
  const command = createHostnameCommand({ allowSet: true, limits: { maxArgumentBytes: 20, maxFileBytes: 2 } });
  for (const [args, stderr] of [
    [["-s", "x".repeat(21)], "hostname: argument budget exceeded\n"],
    [["-s", "-F", "/name"], "hostname: hostname file exceeds size limit\n"],
    [["-s", "one", "two"], "hostname: too many arguments\n"],
  ] as const) {
    assert.deepEqual(await run(command, { ...ctx, args }), { exitCode: 1, stdout: "", stderr });
  }
  const reason = new Error("cancelled");
  await assert.rejects(run(command, { ...ctx, args: ["-s", "changed"], signal: AbortSignal.abort(reason) }), error => error === reason);
  const outputError = new Error("stdout budget");
  await assert.rejects(async () => command.execute({ ...ctx, args: ["-s", "changed"], stdout: { async write() { throw outputError; } } }), error => error === outputError);
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  let started!: () => void;
  const writing = new Promise<void>(resolve => { started = resolve; });
  let completed = false;
  const execution = (async () => command.execute({ ...ctx, args: ["-s", "changed"], stdout: { async write() { started(); await blocked; } } }))()
    .then(result => { completed = true; return result; });
  await writing;
  assert.equal(completed, false);
  release();
  assert.equal((await execution).exitCode, 0);
  assert.equal((await run(command, ctx)).stdout, "sandbox\n");
});
