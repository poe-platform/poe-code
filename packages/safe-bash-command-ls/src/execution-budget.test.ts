import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createLsCommand } from "./index.js";

async function fixture() {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/d");
  for (const name of ["a", "b", "z"]) await writeFuseFile(fs, `/d/${name}`, new Uint8Array());
  const controller = new AbortController();
  let writes = 0;
  const context: CommandContext = {
    command: "ls", args: ["-C", "/d/a", "/d/b", "/d/z"], fs, cwd: "/", env: {},
    stdin: toByteSource(""), signal: controller.signal,
    stdout: { async write() { writes++; } }, stderr: { async write() { writes++; } },
  };
  return { context, clean() {
    assert.equal(writes, 0, "budget rejection produces neither output nor diagnostics");
    assert.equal(controller.signal.aborted, false, "the caller retains ownership of its signal");
  } };
}

for (const reason of [new Error("budget exhausted"), { stop: true }, undefined]) {
  test(`ls rejects before inspection with ${String(reason)}`, async () => {
    const { context, clean } = await fixture();
    let inspected = 0, checks = 0;
    context.fs.lookup = async () => { inspected++; throw new Error("unexpected inspection"); };
    await assert.rejects(async () => createLsCommand().execute({ ...context, checkBudget() { checks++; throw reason; } }), error => error === reason);
    assert.equal(checks, 1);
    assert.equal(inspected, 0);
    clean();
  });
}

test("ls checks argument work before filesystem inspection", async () => {
  const { context, clean } = await fixture();
  let inspected = 0, checks = 0;
  const reason = { arguments: true };
  context.fs.lookup = async () => { inspected++; throw new Error("unexpected inspection"); };
  await assert.rejects(async () => createLsCommand().execute({ ...context,
    args: ["-" + "a".repeat(100), "/d/a"],
    checkBudget() { if (++checks === 10) throw reason; },
  }), error => error === reason);
  assert.equal(checks, 10);
  assert.equal(inspected, 0);
  clean();
});

// Instrument checkpoints in the named local work, without adding production test hooks
// or depending on the number of checks performed by filesystem dependencies.
for (const phase of ["inspect", "sort", "renderEntries"] as const) for (const undefinedReason of [false, true]) {
  test(`ls preserves a later budget rejection during ${phase}, undefined: ${undefinedReason}`, async () => {
    const { context, clean } = await fixture();
    const reason = undefinedReason ? undefined : { phase };
    let checks = 0;
    await assert.rejects(async () => createLsCommand().execute({ ...context, checkBudget() {
      if (new Error().stack!.includes(phase === "sort" ? "Array.sort" : `at ${phase} (`) && ++checks === 2) throw reason;
    } }), error => error === reason);
    assert.equal(checks, 2);
    clean();
  });
}

for (const layout of ["-C", "-x"]) test(`ls ${layout} checks repeated column searches`, async () => {
  const { context, clean } = await fixture();
  const name = "/d/" + "x".repeat(40);
  await writeFuseFile(context.fs, name, new Uint8Array());
  const count = 160;
  let checks = 0;
  const reason = { layout };
  await assert.rejects(async () => createLsCommand().execute({ ...context,
    args: [layout, "-U", "-w480", ...Array<string>(count).fill(name)],
    checkBudget() {
      if (new Error().stack!.includes("at renderEntries (") && ++checks === count * 3) throw reason;
    },
  }), error => error === reason);
  assert.equal(checks, count * 3, "checks continue beyond a single pass over names");
  clean();
});

test("ls directory rejection releases shared listing reservations and handles", async () => {
  const { context, clean } = await fixture();
  let live = 0, opened = 0, released = 0;
  const opendir = context.fs.opendir, releasedir = context.fs.releasedir;
  context.fs.opendir = async (...args) => { opened++; return opendir(...args); };
  context.fs.releasedir = async (...args) => { released++; await releasedir(...args); };
  const reason = { directory: true };
  await assert.rejects(async () => createLsCommand().execute({ ...context, args: ["-C", "/d"],
    memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
    checkBudget() { if (opened && live) throw reason; },
  }), error => error === reason);
  assert.equal(live, 0);
  assert.equal(opened, 1);
  assert.equal(released, opened);
  clean();
});
