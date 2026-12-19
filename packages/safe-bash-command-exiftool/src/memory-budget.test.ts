import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createExiftoolCommand, type ExiftoolCommandOptions } from "./command.js";

// Reported 16 × 12 PNG, kept in memory throughout the regression.
const png = new Uint8Array(Buffer.from("89504e470d0a1a0a0000000d49484452000000100000000c0802000000e485aad60000002a49444154789c63bc2e27c9800de8ef13c12ace8455140f180e1a58dc45966295f8c8104d1d1b868306003f70047541b060530000000049454e44ae426082", "hex"));

async function setup(options?: ExiftoolCommandOptions) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.png", png);
  await writeFuseFile(fs, "/destination.png", new TextEncoder().encode("original"));
  const controller = new AbortController();
  const state = { calls: 0, releases: 0, live: 0, peak: 0, reads: 0, publications: 0, stdout: "", stderr: "" };
  let reserve = (_bytes: number) => {};
  let write: () => void | Promise<void> = () => {};
  const read = fs.read.bind(fs), publish = fs.publish!.bind(fs);
  fs.read = async (...args) => { state.reads++; return read(...args); };
  fs.publish = async (...args) => {
    assert.ok(state.live >= png.length + 120, "source and edited image remain admitted during publication");
    state.publications++;
    return publish(...args);
  };
  const cleanups: (() => void | Promise<void>)[] = [];
  return {
    fs, controller, state,
    onReserve(callback: typeof reserve) { reserve = callback; },
    onWrite(callback: typeof write) { write = callback; },
    async cleanup() { for (const close of cleanups) await close(); },
    async execute(args = ["-overwrite_original", "-Title=Sun", "in.png"]) {
      const carrier = createCommandArguments(args);
      return createExiftoolCommand(options).execute({
        command: "exiftool", args: carrier.args, argumentValues: carrier,
        fs, cwd: "/", env: {}, signal: controller.signal,
        memoryBudget: { reserve(bytes: number) {
          state.calls++;
          reserve(bytes);
          state.live += bytes;
          state.peak = Math.max(state.peak, state.live);
          let released = false;
          return () => {
            assert.equal(released, false, "reservation released once");
            released = true; state.live -= bytes; state.releases++;
          };
        } },
        registerCleanup(close) { cleanups.push(close); },
        stdin: (async function* () { yield png.subarray(0, 33); yield png.subarray(33); })(),
        stdout: { async write(bytes) { await write(); state.stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { state.stderr += new TextDecoder().decode(bytes); } },
      });
    },
    async unchanged() {
      assert.equal(state.publications, 0);
      assert.equal(state.stdout, "");
      assert.equal(state.stderr, "");
      assert.deepEqual(await readFuseFile(fs, "/in.png"), png);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/destination.png")), "original");
    },
  };
}

test("shared memory refusal precedes reads and leaves both images intact", async () => {
  const run = await setup();
  const sentinel = new Error("memory refused");
  run.onReserve(bytes => { if (bytes > 0) throw sentinel; });
  await assert.rejects(run.execute(), error => error === sentinel);
  assert.equal(run.state.calls, 1);
  assert.equal(run.state.reads, 0);
  assert.equal(run.state.live, 0);
  await run.unchanged();
});

for (const [stage, size, occurrence] of [["PNG parsing", png.length, 2], ["edited image allocation", 120, 1]] as const) test(`refusal during ${stage} retires prior reservations without publishing`, async () => {
  const run = await setup();
  const sentinel = { reason: "PNG storage refused" };
  let copies = 0;
  run.onReserve(bytes => { if (run.state.reads && bytes === size && ++copies === occurrence) throw sentinel; });
  await assert.rejects(run.execute(), error => error === sentinel);
  assert.ok(run.state.releases > 0);
  assert.equal(run.state.releases, run.state.calls - 1);
  assert.equal(run.state.live, 0);
  await run.unchanged();
});

for (const file of ["in.png", "-"]) test(`permissive owner balances overlapping PNG storage from ${file}`, async () => {
  const run = await setup();
  assert.deepEqual(await run.execute(["-overwrite_original", "-Title=Sun", file]), { exitCode: 0 });
  assert.ok(run.state.peak >= png.length * 2 + 120);
  assert.equal(run.state.calls, run.state.releases);
  assert.equal(run.state.live, 0);
  await run.cleanup();
  assert.equal(run.state.calls, run.state.releases);
  if (file === "in.png") {
    assert.equal((await readFuseFile(run.fs, "/in.png")).length, 120);
    assert.equal(run.state.stdout, "    1 image files updated\n");
  }
});

test("cancellation during retained storage admission balances the owner", async () => {
  const run = await setup();
  const sentinel = new Error("cancel image");
  run.onReserve(() => { if (run.state.reads) run.controller.abort(sentinel); });
  await assert.rejects(run.execute(), error => error === sentinel);
  assert.ok(run.state.calls > 0);
  assert.equal(run.state.calls, run.state.releases);
  assert.equal(run.state.live, 0);
  await run.unchanged();
});

test("output failure retires all image storage", async () => {
  const run = await setup();
  const sentinel = new Error("sink failed");
  run.onWrite(() => { assert.ok(run.state.live >= 120); throw sentinel; });
  assert.deepEqual(await run.execute(["-Title=Sun", "-o", "-", "in.png"]), { exitCode: 1 });
  assert.match(run.state.stderr, /sink failed/);
  assert.ok(run.state.calls > 0);
  assert.equal(run.state.calls, run.state.releases);
  assert.equal(run.state.live, 0);
});

for (const limits of [{ maxInputBytes: 1 }, { maxOutputBytes: 1 }]) test(`local limits still apply: ${JSON.stringify(limits)}`, async () => {
  const run = await setup({ limits });
  await assert.rejects(run.execute(), /budget exceeded/);
  assert.ok(run.state.calls > 0);
  assert.equal(run.state.calls, run.state.releases);
  assert.equal(run.state.live, 0);
  await run.unchanged();
});

test("malformed PNG input releases retained source and parser storage", async () => {
  const run = await setup();
  const corrupt = png.slice(); corrupt[29] = corrupt[29]! ^ 1;
  await writeFuseFile(run.fs, "/in.png", corrupt);
  assert.deepEqual(await run.execute(), { exitCode: 1 });
  assert.match(run.state.stderr, /PNG CRC mismatch/);
  assert.ok(run.state.calls > 0);
  assert.equal(run.state.calls, run.state.releases);
  assert.equal(run.state.live, 0);
  assert.deepEqual(await readFuseFile(run.fs, "/in.png"), corrupt);
});

test("failed filesystem cleanup still releases every reservation", async () => {
  const run = await setup();
  const forget = run.fs.forget.bind(run.fs);
  run.fs.forget = async (...args) => {
    await forget(...args);
    if (run.state.publications) throw new Error("forget failed");
  };
  await assert.rejects(run.execute(), /invocation and cleanup failed/);
  assert.ok(run.state.calls > 0);
  assert.equal(run.state.calls, run.state.releases);
  assert.equal(run.state.live, 0);
});

test("cancellation holds output storage until the pending sink drains", async () => {
  const run = await setup();
  let enter!: () => void, drain!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const drained = new Promise<void>(resolve => { drain = resolve; });
  run.onWrite(async () => { enter(); await drained; });
  const sentinel = new Error("cancel pending output");
  const execution = run.execute(["-Title=Sun", "-o", "-", "in.png"]);
  const rejected = assert.rejects(execution, error => error === sentinel);
  await entered;
  run.controller.abort(sentinel);
  const cleanup = run.cleanup();
  await Promise.resolve();
  assert.ok(run.state.live >= 120, "pending sink still owns the admitted edited bytes");
  drain();
  await rejected;
  await cleanup;
  assert.equal(run.state.calls, run.state.releases);
  assert.equal(run.state.live, 0);
});
