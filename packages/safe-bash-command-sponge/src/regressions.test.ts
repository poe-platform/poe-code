import { linkFusePath, readFuseDirectory, readFuseFile, readlinkFusePath, setattrFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createSpongeCommand, evalSyncSponge } from "./index.js";

import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { type CommandContext, createCommandArguments } from "safe-bash-contracts";

function fixture(args: string[] = [], input = "abcdef") {
  let diagnostic = "";
  let output = "";
  const backing = createMemoryFuseFileSystem();
  const context: CommandContext = {
    command: "sponge", args, cwd: "/", env: {}, fs: { ...backing },
    stdin: { async *[Symbol.asyncIterator]() { yield new TextEncoder().encode(input); } },
    stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } },
    signal: new AbortController().signal,
  };
  return { context, backing, diagnostic: () => diagnostic, output: () => output };
}

test("sponge propagates filesystem output budget failures", async () => {
  const run = fixture(["output"]);
  const failure = Object.assign(new Error("budget exceeded"), { name: "BudgetExceededError" });
  run.context.fs.publish = async () => { throw failure; };
  await assert.rejects(async () => createSpongeCommand().execute(run.context), (error: unknown) => error === failure);
  assert.equal(run.diagnostic(), "");
});

test("sponge propagates cancellation from filesystem calls", async () => {
  const run = fixture(["output"]);
  const controller = new AbortController();
  const reason = new Error("cancelled");
  const context = { ...run.context, signal: controller.signal };
  context.fs.publish = async () => { controller.abort(reason); throw reason; };
  await assert.rejects(async () => createSpongeCommand().execute(context), (error: unknown) => error === reason);
});

test("sponge validates byte argument identity", async () => {
  const run = fixture(["shown"]);
  const values = createCommandArguments(["different"]);
  await assert.rejects(async () => createSpongeCommand().execute({ ...run.context, argumentValues: values }));
});

test("sponge allows timer cancellation with a frozen clock and no setImmediate", async () => {
  const run = fixture([], "x\n".repeat(4096));
  const controller = new AbortController();
  const reason = new Error("timer cancellation");
  const context = { ...run.context, signal: controller.signal,
    stdin: { async *[Symbol.asyncIterator]() { for (let i = 0; i < 2048; i++) yield new Uint8Array(); } } };
  const immediate = Object.getOwnPropertyDescriptor(globalThis, "setImmediate");
  const clock = Object.getOwnPropertyDescriptor(globalThis, "performance");
  Object.defineProperty(globalThis, "setImmediate", { configurable: true, value: undefined });
  Object.defineProperty(globalThis, "performance", { configurable: true, value: { now: () => 0 } });
  const timer = setTimeout(() => controller.abort(reason), 0);
  try { await assert.rejects(async () => createSpongeCommand().execute(context), (error: unknown) => error === reason); }
  finally {
    clearTimeout(timer);
    Object.defineProperty(globalThis, "setImmediate", immediate!);
    Object.defineProperty(globalThis, "performance", clock!);
  }
});

test("sponge append does not swallow cancellation while reading the existing target", async () => {
  const run = fixture(["-a", "output"]);
  await writeFuseFile(run.backing, "/output", new TextEncoder().encode("OLD"));
  const controller = new AbortController();
  const reason = new Error("append cancelled");
  run.context.fs.read = async () => { controller.abort(reason); throw reason; };
  await assert.rejects(async () => createSpongeCommand().execute({ ...run.context, signal: controller.signal }), (error: unknown) => error === reason);
});

test('sponge append preserves the target on a non-ENOENT read failure', async () => {
  const run = fixture(['-a', 'output']);
  const original = new TextEncoder().encode('original');
  await writeFuseFile(run.backing, '/output', original);
  const failure = new Error('read denied');
  run.context.fs.read = async () => { throw failure; };
  assert.equal((await createSpongeCommand().execute(run.context)).exitCode, 1);
  assert.equal(run.diagnostic(), 'read file: Input/output error\n');
  assert.equal(run.output(), '');
  assert.deepEqual(await readFuseFile(run.backing, '/output'), original);
});

test('sponge bounds existing append data before allocating it', async () => {
  const run = fixture(['-a', 'output'], 'new');
  await writeFuseFile(run.backing, '/output', new TextEncoder().encode('old'));
  run.context.fs.read = async () => { assert.fail("oversized append must be rejected before reading"); };
  assert.equal((await createSpongeCommand({ maxBufferedBytes: 5 }).execute(run.context)).exitCode, 1);
  assert.deepEqual(await readFuseFile(run.backing, '/output'), new TextEncoder().encode('old'));
});

for (const maxBufferedBytes of [8, Infinity]) {
  test(`sponge preserves write-only append targets with limit ${maxBufferedBytes}`, async () => {
    const run = fixture(['-a', 'output'], 'new');
    const original = new TextEncoder().encode('old');
    await writeFuseFile(run.backing, '/output', original);
    await setattrFusePath(run.backing, '/output', { mode: 0o200 });
    assert.equal((await createSpongeCommand({ maxBufferedBytes }).execute(run.context)).exitCode, 1);
    assert.equal(run.diagnostic(), "read file: Permission denied\n");
    await setattrFusePath(run.backing, '/output', { mode: 0o600 });
    assert.deepEqual(await readFuseFile(run.backing, '/output'), original);
  });
  for (const existing of [undefined, 'old']) {
    test(`sponge appends safely to ${existing ?? 'missing'} targets with limit ${maxBufferedBytes}`, async () => {
      const run = fixture(['-a', 'output'], 'new');
      if (existing) await writeFuseFile(run.backing, '/output', new TextEncoder().encode(existing));
      assert.equal((await createSpongeCommand({ maxBufferedBytes }).execute(run.context)).exitCode, 0);
      assert.deepEqual(await readFuseFile(run.backing, '/output'), new TextEncoder().encode((existing ?? '') + 'new'));
    });
  }
}

for (const append of [false, true]) {
  test(`sponge ${append ? "append" : "overwrite"} replaces regular files without changing hard links`, async () => {
    const run = fixture(append ? ["-a", "output"] : ["output"], "NEW");
    const fs = run.backing;
    await writeFuseFile(fs, "/output", new TextEncoder().encode("OLD"));
    await setattrFusePath(fs, "/output", { mode: 0o640 });
    await linkFusePath(fs, "/output", "/alias");
    assert.equal((await createSpongeCommand().execute(run.context)).exitCode, 0);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/alias")), "OLD");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output")), append ? "OLDNEW" : "NEW");
    assert.equal((await statFusePath(fs, "/output")).mode! & 0o7777, 0o640);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["alias", "output"]);
  });

  for (const existing of ["OLD", undefined]) {
    for (const maxBufferedBytes of [3, Infinity]) {
      test(`sponge ${append ? "append" : "overwrite"} overwrites through ${existing ? "existing" : "dangling"} symlinks with limit ${maxBufferedBytes}`, async () => {
        const run = fixture(append ? ["-a", "output"] : ["output"], "NEW");
        const fs = run.backing;
        if (existing) {
          await writeFuseFile(fs, "/target", new TextEncoder().encode(existing));
          await linkFusePath(fs, "/target", "/alias");
        }
        await symlinkFusePath(fs, "/target", "/output");
        assert.equal((await createSpongeCommand({ maxBufferedBytes }).execute(run.context)).exitCode, 0, run.diagnostic());
        assert.equal(await readlinkFusePath(fs, "/output"), "/target");
        assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/target")), "NEW");
        if (existing) assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/alias")), "NEW");
      });
    }
  }
}

for (const append of [false, true]) {
  test(`sponge preserves the destination and removes staging after publication failure (append=${append})`, async () => {
    const run = fixture(append ? ["-a", "output"] : ["output"], "NEW");
    const fs = run.backing;
    await writeFuseFile(fs, "/output", new TextEncoder().encode("OLD"));
    const failure = new Error("rename failed");
    run.context.fs.publish = async () => { throw failure; };
    assert.equal((await createSpongeCommand().execute(run.context)).exitCode, 1);
    assert.equal(run.diagnostic(), "error writing buffer to output file: Input/output error\n");
    assert.equal(run.output(), "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output")), "OLD");
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["output"]);
  });
}

for (const args of [["-"], ["--", "-"], ["-a", "-"], ["-a", "--", "-"]]) {
  for (const existing of [undefined, "old"]) {
    test(`sponge ${args.join(" ")} writes to ${existing === undefined ? "a new" : "an existing"} literal dash file`, async () => {
      const run = fixture(args, "abc");
      if (existing !== undefined) await writeFuseFile(run.backing, "/-", new TextEncoder().encode(existing));
      assert.equal((await createSpongeCommand().execute(run.context)).exitCode, 0);
      assert.equal(run.output(), "");
      assert.equal(run.diagnostic(), "");
      assert.deepEqual(await readFuseFile(run.backing, "/-"), new TextEncoder().encode(
        (args.includes("-a") ? existing ?? "" : "") + "abc",
      ));
    });
  }
}

for (const args of [[], ["-a"]]) {
  test(`sponge ${args.join(" ")} writes to stdout without a file operand`, async () => {
    const run = fixture(args, "abc");
    await writeFuseFile(run.backing, "/-", new TextEncoder().encode("old"));
    assert.equal((await createSpongeCommand().execute(run.context)).exitCode, 0);
    assert.equal(run.output(), "abc");
    assert.equal(run.diagnostic(), "");
    assert.deepEqual(await readFuseFile(run.backing, "/-"), new TextEncoder().encode("old"));
  });
}

for (const args of [["-"], ["--", "-"]]) {
  for (const bytes of [new TextEncoder().encode("abc"), new Uint8Array([0, 255, 10])]) {
    test(`sponge sync ${args.join(" ")} defers literal dash file bytes ${bytes}`, () => {
      assert.equal(evalSyncSponge(bytes, args, undefined, () => {
        assert.fail("file writes must use the command executor");
      }), undefined);
    });
  }
}

test("sponge sync falls back for literal dash append and unavailable writes", () => {
  const bytes = new TextEncoder().encode("abc");
  for (const args of [["-a", "-"], ["-a", "--", "-"]]) {
    assert.equal(evalSyncSponge(bytes, args, undefined, () => {
      assert.fail("append must fall back before writing");
    }), undefined);
  }
  assert.equal(evalSyncSponge(bytes, ["-"]), undefined);
  assert.equal(evalSyncSponge(bytes, ["-"], undefined, () => false), undefined);
});

test("sponge sync writes to stdout without a file operand", () => {
  const bytes = new TextEncoder().encode("abc");
  for (const args of [[], ["-a"]]) assert.equal(evalSyncSponge(bytes, args), "abc");
});
