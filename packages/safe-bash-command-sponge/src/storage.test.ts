import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, resolveFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { defaultStorageCacheBytes } from "@poe-code/safe-fs/storage";
import { FsError, type CommandContext } from "safe-bash-contracts";
import { bindFileOutputBudget } from "safe-bash-contracts/filesystem-output-budget";
import { createSpongeCommand } from "./index.js";

async function fixture(args: string[] = []) {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/work/scratch", { recursive: true });
  await writeFuseFile(backing, "/work/output", Uint8Array.of(79, 76, 68));
  const scratch = await resolveFusePath(backing, "/work/scratch");
  const controller = new AbortController();
  const output: number[] = [];
  let diagnostic = "", opened = 0, released = 0, resident = 0, peak = 0, ended = false;
  const context: CommandContext = {
    command: "sponge", args, cwd: "/work", env: { TMPDIR: "scratch" }, signal: controller.signal,
    fs: { ...backing,
      async createAnonymous(parent, mode, options) {
        assert.equal(parent, scratch.ino);
        assert.equal(mode, 0o600);
        opened++;
        return backing.createAnonymous!(parent, mode, options);
      },
      async release(...args) { released++; return backing.release(...args); },
    },
    memoryBudget: { reserve(bytes) {
      // Three page buffers plus the retained spill handle's bookkeeping.
      assert.ok(resident + bytes <= 3 * 16384 + 128, "resident storage must remain bounded");
      resident += bytes; peak = Math.max(peak, resident);
      return () => { resident -= bytes; };
    } },
    stdin: (async function* () {
      const chunk = new Uint8Array(12000);
      for (let i = 0; i < 5; i++) { chunk.fill(i); yield chunk; }
      assert.deepEqual(await readFuseFile(backing, "/work/output"), Uint8Array.of(79, 76, 68));
      ended = true;
    })(),
    stdout: { async write(bytes) { assert.ok(ended, "stdout must wait for EOF"); assert.ok(bytes.length <= 16384); output.push(...bytes); } },
    stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } },
  };
  return { context, backing, controller, output, diagnostic: () => diagnostic,
    opened: () => opened, released: () => released, resident: () => resident, peak: () => peak };
}

for (const args of [[], ["output"], ["-a", "output"]]) {
  test(`sponge spills to TMPDIR and replays owned bytes after EOF: ${args.join(" ")}`, async () => {
    const run = await fixture(args);
    const result = await createSpongeCommand().execute(run.context);
    assert.equal(result.exitCode, 0, run.diagnostic());
    const expected = Uint8Array.from({ length: 60000 }, (_, i) => Math.floor(i / 12000));
    const actual = args.length ? await readFuseFile(run.backing, "/work/output") : Uint8Array.from(run.output);
    assert.deepEqual(actual, args.includes("-a") ? Uint8Array.from([79, 76, 68, ...expected]) : expected);
    assert.equal(run.opened(), 1);
    assert.ok(run.released() >= 1);
    assert.ok(run.peak() > 0);
    assert.equal(run.resident(), 0);
    assert.deepEqual(await readFuseDirectory(run.backing, "/work/scratch"), []);
  });
}

for (const size of [3, 60000]) {
  test(`sponge checks TMPDIR only when spilling ${size} bytes`, async () => {
    const run = await fixture(["output"]);
    const result = await createSpongeCommand().execute({ ...run.context, env: { TMPDIR: "/missing" },
      stdin: (async function* () { yield new Uint8Array(size).fill(42); })() });
    assert.equal(result.exitCode, size === 3 ? 0 : 1, run.diagnostic());
    assert.deepEqual(await readFuseFile(run.backing, "/work/output"), size === 3 ? new Uint8Array(3).fill(42) : Uint8Array.of(79, 76, 68));
    assert.equal(run.resident(), 0);
  });
}

for (const failure of ["input", "cancel", "quota", "publish", "spill"]) {
  test(`sponge cleans spilled input and preserves the destination after ${failure} failure`, async () => {
    const run = await fixture(["output"]);
    const reason = new Error(failure);
    const context = { ...run.context, stdin: (async function* () {
      yield new Uint8Array(40000);
      if (failure === "input") throw reason;
      if (failure === "cancel") run.controller.abort(reason);
      yield new Uint8Array(40000);
    })() };
    if (failure === "publish") context.fs.publish = async () => { throw reason; };
    if (failure === "spill") context.fs.write = async () => { throw new FsError("ENOSPC"); };
    const execute = () => createSpongeCommand(failure === "quota" ? { maxBufferedBytes: 50000 } : {}).execute(context);
    if (failure === "cancel") await assert.rejects(async () => execute(), error => error === reason);
    else assert.equal((await execute()).exitCode, 1);
    assert.equal(run.opened(), 1);
    assert.ok(run.released() >= 1);
    assert.equal(run.resident(), 0);
    assert.deepEqual(await readFuseFile(run.backing, "/work/output"), Uint8Array.of(79, 76, 68));
    assert.deepEqual(await readFuseDirectory(run.backing, "/work/scratch"), []);
  });
}

test("sponge spills beyond the default cache without an explicit memory budget", async () => {
  const run = await fixture(["output"]);
  const { memoryBudget: ignoredBudget, ...context } = run.context;
  const result = await createSpongeCommand().execute({ ...context, env: { TMPDIR: "/missing" },
    stdin: (async function* () { yield new Uint8Array(defaultStorageCacheBytes + 1); })() });
  assert.equal(result.exitCode, 1);
  assert.match(run.diagnostic(), /No such file or directory/);
  assert.deepEqual(await readFuseFile(run.backing, "/work/output"), Uint8Array.of(79, 76, 68));
});


for (const publish of [true, false]) test(`sponge preserves the destination when the output budget rejects replay (publish=${publish})`, async () => {
  const run = await fixture(["output"]);
  if (!publish) delete run.context.fs.publish;
  const failure = Object.assign(new Error("output budget exceeded"), { name: "BudgetExceededError" });
  let written = 0;
  const context = { ...run.context, registerCleanup() {} };
  bindFileOutputBudget(context, sink => ({ async write(bytes) {
    written += bytes.length;
    if (written > 20000) throw failure;
    await sink.write(bytes);
  } }));
  await assert.rejects(async () => createSpongeCommand().execute(context), error => error === failure);
  assert.equal(run.opened(), 1);
  assert.equal(run.resident(), 0);
  assert.deepEqual(await readFuseFile(run.backing, "/work/output"), Uint8Array.of(79, 76, 68));
});

for (const env of [{}, { TMPDIR: "" }, { TMPDIR: "/work/scratch" }]) {
  test(`sponge selects scratch storage for ${JSON.stringify(env)}`, async () => {
    const run = await fixture(["output"]);
    const parent = await resolveFusePath(run.backing, env.TMPDIR || "/work");
    let opened = 0;
    run.context.fs.createAnonymous = async (ino, mode, options) => {
      assert.equal(ino, parent.ino); opened++;
      return run.backing.createAnonymous!(ino, mode, options);
    };
    assert.equal((await createSpongeCommand().execute({ ...run.context, env })).exitCode, 0, run.diagnostic());
    assert.equal(opened, 1);
    await parent.forget();
  });
}
