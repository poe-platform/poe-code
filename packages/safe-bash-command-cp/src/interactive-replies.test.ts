import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError, type ByteSource, type CommandContext } from "safe-bash-contracts";
import { createCpCommand } from "./index.js";

async function fixture() {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/out");
  for (const name of ["a", "b"]) {
    await writeFuseFile(fs, `/${name}`, Uint8Array.of(1));
    await writeFuseFile(fs, `/out/${name}`, Uint8Array.of(2));
  }
  return fs;
}

function context(fs: CommandContext["fs"], stdin: ByteSource): CommandContext {
  return {
    command: "cp", args: ["-i", "/a", "/b", "/out"], cwd: "/", env: {}, fs, stdin,
    signal: new AbortController().signal,
    stdout: { async write() {} }, stderr: { async write() {} },
  };
}

test("cp drains multi-chunk replies without retaining reply buffers or consuming the next answer", async t => {
  const fs = await fixture();
  const block = new Uint8Array(4096).fill(0x79);
  const tail = Uint8Array.of(10, 0x6e, 10);
  let reading = false, closed = false, pulls = 0, prompts = 0, live = 0;
  const stdin = { async *[Symbol.asyncIterator]() {
    try {
      reading = true;
      pulls++; yield block;
      pulls++; yield block;
      reading = false;
      pulls++; yield tail;
      assert.fail("must not pull beyond the last required reply");
    } finally { reading = false; closed = true; }
  } };
  const replyAllocations: number[] = [];
  const constructorMock = t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {
    construct(target, args) {
      const array = Reflect.construct(target, args) as Uint8Array;
      if (reading) replyAllocations.push(array.byteLength);
      return array;
    },
  }));
  const ctx = context(fs, stdin);
  try {
    const result = await createCpCommand().execute({ ...ctx,
      memoryBudget: { reserve(bytes) {
        if (reading || live + bytes > 32768) throw new FsError("ENOMEM");
        live += bytes;
        let released = false;
        return () => { assert.equal(released, false); released = true; live -= bytes; };
      } },
      stderr: { async write(chunk) {
        assert.match(new TextDecoder().decode(chunk), /^cp: overwrite /);
        assert.equal(pulls, prompts === 0 ? 0 : 3);
        prompts++;
      } },
    });
    assert.deepEqual(replyAllocations, [], "reply storage must not grow with the answer");
    constructorMock.mock.restore();
    assert.equal(result.exitCode, 1);
    assert.equal(prompts, 2);
    assert.equal(pulls, 3);
    assert.equal(closed, true);
    assert.equal(live, 0);
    assert.deepEqual(await readFuseFile(fs, "/out/a"), Uint8Array.of(1));
    assert.deepEqual(await readFuseFile(fs, "/out/b"), Uint8Array.of(2));
  } finally {
    constructorMock.mock.restore();
    await fs.destroy();
  }
});

for (const [chunks, expected] of [
  [["", "\n", "Y"], [2, 1]],
  [["y\n\n"], [1, 2]],
  [["y"], [1, 2]],
  [[""], [2, 2]],
  [["n", "yyy\ny\n"], [2, 1]],
] as const) {
  test(`cp preserves empty-line and EOF replies: ${JSON.stringify(chunks)}`, async () => {
    const fs = await fixture();
    let closed = false;
    const stdin = { async *[Symbol.asyncIterator]() {
      try { for (const chunk of chunks) yield new TextEncoder().encode(chunk); }
      finally { closed = true; }
    } };
    try {
      assert.equal((await createCpCommand().execute(context(fs, stdin))).exitCode, 1);
      assert.deepEqual(await readFuseFile(fs, "/out/a"), Uint8Array.of(expected[0]));
      assert.deepEqual(await readFuseFile(fs, "/out/b"), Uint8Array.of(expected[1]));
      assert.equal(closed, true);
    } finally { await fs.destroy(); }
  });
}

for (const failure of ["error", "abort"] as const) {
  test(`cp closes a partially drained reply on ${failure} without overwriting`, async () => {
    const fs = await fixture(), controller = new AbortController();
    const reason = new Error("reply interrupted");
    let closed = false;
    const stdin = { async *[Symbol.asyncIterator]() {
      try {
        yield new Uint8Array(4096).fill(0x79);
        if (failure === "abort") controller.abort(reason);
        throw reason;
      } finally { closed = true; }
    } };
    try {
      const operation = createCpCommand().execute({ ...context(fs, stdin), signal: controller.signal });
      if (failure === "abort") await assert.rejects(async () => operation, error => error === reason);
      else assert.equal((await operation).exitCode, 1);
      assert.equal(closed, true);
      for (const name of ["a", "b"]) assert.deepEqual(await readFuseFile(fs, `/out/${name}`), Uint8Array.of(2));
    } finally { await fs.destroy(); }
  });
}
