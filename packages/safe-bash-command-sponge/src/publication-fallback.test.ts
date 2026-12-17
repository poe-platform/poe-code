import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { linkFusePath, readFuseDirectory, readFuseFile, setattrFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError, type CommandContext } from "safe-bash-contracts";
import { bindFileOutputBudget } from "safe-bash-contracts/filesystem-output-budget";
import { createSpongeCommand } from "./index.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

async function fixture(append = false, existing = true) {
  const backing = createMemoryFuseFileSystem();
  if (existing) {
    await writeFuseFile(backing, "/output", encoder.encode("OLD"));
    await setattrFusePath(backing, "/output", { mode: 0o640 });
    await linkFusePath(backing, "/output", "/alias");
  }
  let stdout = "";
  let stderr = "";
  const context: CommandContext = {
    command: "sponge", args: [...(append ? ["-a"] : []), "output"], cwd: "/", env: {},
    fs: { ...backing }, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {
      yield encoder.encode("NEW");
      if (existing) assert.equal(decoder.decode(await readFuseFile(backing, "/output")), "OLD", "input must finish before writing");
    } },
    stdout: { async write(bytes) { stdout += decoder.decode(bytes); } },
    stderr: { async write(bytes) { stderr += decoder.decode(bytes); } },
  };
  return { context, backing, stdout: () => stdout, stderr: () => stderr };
}

// moreutils 0.69 sponge.c: failed rename falls back to fopen/write. SafeFS's
// conditional-publication contract allows providers to refuse publication.
for (const route of ["atomic", "missing publish", "missing revision", "ENOTSUP", "EXDEV", "EACCES"] as const) {
  for (const append of [false, true]) {
    test(`sponge ${append ? "appends" : "overwrites"} with ${route}`, async () => {
      const run = await fixture(append);
      if (route === "missing publish") delete run.context.fs.publish;
      else if (route === "missing revision") {
        run.context.fs.lookup = async (...args) => {
          const entry = await run.backing.lookup(...args);
          const { revision: ignoredRevision, ...attr } = entry.attr;
          return { ...entry, attr };
        };
        run.context.fs.publish = async () => { assert.fail("cannot publish without a revision"); };
      } else if (route !== "atomic") {
        run.context.fs.publish = async () => { throw new FsError(route, { syscall: "publish" }); };
      }
      assert.equal((await createSpongeCommand().execute(run.context)).exitCode, 0, run.stderr());
      const expected = append ? "OLDNEW" : "NEW";
      assert.equal(decoder.decode(await readFuseFile(run.backing, "/output")), expected);
      assert.equal(decoder.decode(await readFuseFile(run.backing, "/alias")), route === "atomic" ? "OLD" : expected);
      assert.equal((await statFusePath(run.backing, "/output")).mode! & 0o7777, 0o640);
      assert.deepEqual((await readFuseDirectory(run.backing, "/")).map(entry => decoder.decode(entry.name)).sort(), ["alias", "output"]);
      assert.equal(run.stdout(), "");
      assert.equal(run.stderr(), "");
    });
  }
}

for (const append of [false, true]) {
  test(`sponge creates missing files without publication (append=${append})`, async () => {
    const run = await fixture(append, false);
    delete run.context.fs.publish;
    assert.equal((await createSpongeCommand().execute(run.context)).exitCode, 0, run.stderr());
    assert.equal(decoder.decode(await readFuseFile(run.backing, "/output")), "NEW");
    assert.equal(run.stdout(), "");
    assert.equal(run.stderr(), "");
  });
}

for (const [code, message] of [["EAGAIN", "Resource temporarily unavailable"], ["ENOSPC", "No space left on device"], ["EIO", "Input/output error"]] as const) {
  test(`sponge preserves the destination on ${code}`, async () => {
    const run = await fixture();
    run.context.fs.publish = async () => { throw new FsError(code, { syscall: "publish" }); };
    assert.equal((await createSpongeCommand().execute(run.context)).exitCode, 1);
    assert.ok(run.stderr().includes(message), run.stderr());
    assert.equal(run.stdout(), "");
    assert.equal(decoder.decode(await readFuseFile(run.backing, "/output")), "OLD");
  });
}

test("sponge fallback preserves append input and output accounting after publication reads", async () => {
  const run = await fixture(true);
  run.context.fs.publish = async (_parent, _name, source) => {
    for await (const ignoredBytes of source) { /* A failed private upload never commits. */ }
    throw new FsError("EXDEV", { syscall: "publish" });
  };
  const totals: number[] = [];
  let written = 0;
  const context = { ...run.context, registerCleanup() {}, inputBudget: {
    maxBytes: 6, check(total: number) { totals.push(total); assert.ok(total <= 6); },
  } };
  bindFileOutputBudget(context, sink => ({ async write(bytes) { written += bytes.length; await sink.write(bytes); } }));
  assert.equal((await createSpongeCommand({ maxBufferedBytes: 6 }).execute(context)).exitCode, 0, run.stderr());
  assert.deepEqual(totals, [3, 6]);
  assert.equal(written, 3);
  assert.equal(decoder.decode(await readFuseFile(run.backing, "/output")), "OLDNEW");
});

for (const failure of ["combined limit", "read denied", "write denied", "cancelled"] as const) {
  test(`sponge fallback preserves the target on ${failure}`, async () => {
    const run = await fixture(true);
    delete run.context.fs.publish;
    if (failure === "read denied") run.context.fs.read = async () => { throw new FsError("EACCES"); };
    if (failure === "write denied") await setattrFusePath(run.backing, "/output", { mode: 0o440 });
    const controller = new AbortController();
    const reason = new Error("cancelled");
    if (failure === "cancelled") run.context.fs.read = async () => { controller.abort(reason); throw reason; };
    const result = createSpongeCommand({ maxBufferedBytes: failure === "combined limit" ? 5 : 6 })
      .execute({ ...run.context, signal: controller.signal });
    if (failure === "cancelled") await assert.rejects(async () => result, error => error === reason);
    else assert.equal((await result).exitCode, 1);
    assert.equal(decoder.decode(await readFuseFile(run.backing, "/output")), "OLD");
    assert.equal(run.stdout(), "");
  });
}

for (const budget of ["input", "output"] as const) {
  test(`sponge fallback propagates ${budget} budget rejection before writing`, async () => {
    const run = await fixture(true);
    delete run.context.fs.publish;
    const reason = Object.assign(new Error("budget exceeded"), { name: "BudgetExceededError" });
    const context = { ...run.context, registerCleanup() {}, ...(budget === "input" ? {
      inputBudget: { maxBytes: 3, check(total: number) { if (total > 3) throw reason; } },
    } : {}) };
    if (budget === "output") bindFileOutputBudget(context, () => ({ async write() { throw reason; } }));
    await assert.rejects(async () => createSpongeCommand().execute(context), error => error === reason);
    assert.equal(decoder.decode(await readFuseFile(run.backing, "/output")), "OLD");
  });
}

test("sponge fallback replays spilled binary append data after publication consumes it", async () => {
  const run = await fixture(true);
  run.context.fs.publish = async (_parent, _name, source) => {
    for await (const ignoredBytes of source) { /* Consume the complete private upload. */ }
    throw new FsError("EXDEV");
  };
  const bytes = Uint8Array.from({ length: 40000 }, (_, i) => i % 256);
  assert.equal((await createSpongeCommand().execute({ ...run.context,
    memoryBudget: { reserve() { return () => {}; } },
    stdin: (async function* () { yield bytes; })(),
  })).exitCode, 0, run.stderr());
  assert.deepEqual(await readFuseFile(run.backing, "/output"), Uint8Array.from([...encoder.encode("OLD"), ...bytes]));
  assert.deepEqual((await readFuseDirectory(run.backing, "/")).map(entry => decoder.decode(entry.name)).sort(), ["alias", "output"]);
});

test("sponge does not mistake a staged input failure for unsupported publication", async () => {
  const run = await fixture(true);
  let publishing = false;
  run.context.fs.read = async (...args) => {
    if (publishing) throw new FsError("ENOTSUP", { syscall: "read" });
    return run.backing.read(...args);
  };
  run.context.fs.publish = async (parent, name, source, options) => {
    publishing = true;
    return run.backing.publish!(parent, name, source, options);
  };
  assert.equal((await createSpongeCommand().execute({ ...run.context,
    memoryBudget: { reserve() { return () => {}; } },
    stdin: (async function* () { yield new Uint8Array(40000); })(),
  })).exitCode, 1);
  assert.equal(decoder.decode(await readFuseFile(run.backing, "/output")), "OLD");
});
