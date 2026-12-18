import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { FsError, toByteSource, type CommandContext } from "safe-bash-contracts";
import { scheduleTurn } from "safe-bash-contracts/yield";
import { createEnvCommand } from "./index.js";

function invocation(args: readonly string[], env: Record<string, string> = { A: "old", B: "parent" }) {
  const output = { stdout: "", stderr: "", children: 0 };
  const context: CommandContext = {
    command: "env", args, env, cwd: "/", fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { output.stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { output.stderr += new TextDecoder().decode(bytes); } },
    invoke: async () => { output.children++; return { exitCode: 23 }; },
  };
  return { context, output };
}

for (const args of [[], ["-i", "A=1", "child"], ["--help"]]) {
  test(`env rejects an owning budget denial before effects: ${args.join(" ")}`, async () => {
    for (const reason of [{ budget: "denied" }, new FsError("EFBIG"), undefined]) {
      const { context, output } = invocation(args);
      await assert.rejects(async () => createEnvCommand().execute({ ...context, checkBudget() { throw reason; } }),
        error => Object.is(error, reason));
      assert.deepEqual(output, { stdout: "", stderr: "", children: 0 });
      assert.deepEqual(context.env, { A: "old", B: "parent" });
    }
  });
}

for (const child of [false, true]) {
  test(`env checks between inherited entries before ${child ? "dispatch" : "listing"}`, async () => {
    const parent: Record<string, string> = {};
    let reads = 0;
    for (let index = 0; index < 12; index++) Object.defineProperty(parent, `V${index}`, {
      enumerable: true, get() { reads++; return "parent"; },
    });
    const descriptors = Object.getOwnPropertyDescriptors(parent);
    const { context, output } = invocation(child ? ["child"] : [], parent);
    const reason = { budget: "copy" };
    await assert.rejects(async () => createEnvCommand().execute({ ...context, checkBudget() {
      if (reads >= 3) throw reason;
    } }), error => error === reason);
    assert.equal(reads, 3);
    assert.deepEqual(Object.getOwnPropertyDescriptors(parent), descriptors);
    assert.deepEqual(output, { stdout: "", stderr: "", children: 0 });
  });

  test(`env stops partway through assignments before ${child ? "dispatch" : "listing"}`, async () => {
    const assignments = Array.from({ length: 12 }, (_, index) => `V${index}=new`);
    const { context, output } = invocation(["-v", ...assignments, ...(child ? ["child"] : [])]);
    const reason = new FsError("EFBIG");
    let denied = false;
    await assert.rejects(async () => createEnvCommand().execute({ ...context, checkBudget() {
      if (!denied && output.stderr.includes("V2=new\n")) { denied = true; throw reason; }
    } }), error => error === reason);
    assert.equal(output.stderr, "setenv:   V0=new\nsetenv:   V1=new\nsetenv:   V2=new\n");
    assert.equal(output.stdout, "");
    assert.equal(output.children, 0);
    assert.deepEqual(context.env, { A: "old", B: "parent" });
  });
}

test("env checks between emitted entries", async () => {
  const { context, output } = invocation([]);
  const reason = { budget: "output" };
  await assert.rejects(async () => createEnvCommand().execute({ ...context, checkBudget() {
    if (output.stdout) throw reason;
  } }), error => error === reason);
  assert.deepEqual(output, { stdout: "A=old\n", stderr: "", children: 0 });
});

test("env yields while copying entries and preserves scheduled cancellation", async () => {
  const controller = new AbortController();
  const reason = { cancelled: true };
  const parent: Record<string, string> = {};
  let reads = 0;
  for (let index = 0; index < 512; index++) Object.defineProperty(parent, `V${index}`, {
    enumerable: true, get() {
      if (++reads === 1) scheduleTurn(() => controller.abort(reason));
      return "value";
    },
  });
  const { context, output } = invocation(["child"], parent);
  await assert.rejects(async () => createEnvCommand().execute({ ...context, signal: controller.signal }), error => error === reason);
  assert.ok(reads > 0 && reads <= 256, `read ${reads} entries before cancellation`);
  assert.deepEqual(output, { stdout: "", stderr: "", children: 0 });
});

test("env checks and yields between chunks of a single output value", async () => {
  const { context, output } = invocation([], { VALUE: "x".repeat(16384) });
  const reason = { budget: "bytes" };
  await assert.rejects(async () => createEnvCommand().execute({ ...context, checkBudget() {
    if (output.stdout.length >= 4096) throw reason;
  } }), error => error === reason);
  assert.ok(output.stdout.length <= 8192);
  assert.equal(output.stderr, "");
});

test("env forwards the owner budget into split-string expansion", async () => {
  let reads = 0;
  const { context, output } = invocation(["-i", "-S", "${VALUE} ".repeat(12)], {
    get VALUE() { reads++; return "A=value"; },
  });
  const reason = { budget: "split" };
  await assert.rejects(async () => createEnvCommand().execute({ ...context, checkBudget() {
    if (reads >= 3) throw reason;
  } }), error => error === reason);
  assert.equal(reads, 3);
  assert.deepEqual(output, { stdout: "", stderr: "", children: 0 });
});

test("env keeps exact UTF-8 argument limits across a checkpoint boundary", async () => {
  const assignment = "A=" + "x".repeat(4093) + "😀";
  const expected = new TextEncoder().encode(assignment + "\n");
  for (const allowed of [false, true]) {
    const { context, output } = invocation(["-i", assignment]);
    const chunks: Uint8Array[] = [];
    const result = await createEnvCommand({ limits: { maxArgumentBytes: expected.length + (allowed ? 1 : 0) } }).execute({
      ...context, checkBudget() {}, stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
    });
    assert.equal(result.exitCode, allowed ? 0 : 1);
    assert.deepEqual(Buffer.concat(chunks), Buffer.from(allowed ? expected : []));
    assert.equal(output.children, 0);
  }
});

test("env releases environment memory after a later owning budget denial", async () => {
  const { context, output } = invocation(["-v", "A=new", "B=new", "child"]);
  const reason = { budget: "after admission" };
  let live = 0;
  let releases = 0;
  await assert.rejects(async () => createEnvCommand().execute({ ...context,
    memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; releases++; }; } },
    checkBudget() { if (output.stderr) throw reason; },
  }), error => error === reason);
  assert.equal(live, 0);
  assert.equal(releases, 1);
  assert.equal(output.stdout, "");
  assert.equal(output.children, 0);
});
