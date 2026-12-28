import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { bindFileOutputBudget } from "safe-bash-contracts/filesystem-output";
import { createSedCommand } from "./index.js";

test("sed in-place reuses its sole owned output chunk", async t => {
  const fs = createMemoryFuseFileSystem();
  const input = new Uint8Array(65537).fill(120);
  input[input.length - 1] = 10;
  await writeFuseFile(fs, "/input", input);
  const copy = t.mock.method(Uint8Array.prototype, "set");
  const context: CommandContext = {
    command: "sed", args: ["-i.bak", "b", "/input"], cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal, registerCleanup() {},
    stdout: { async write() { assert.fail("unexpected stdout"); } },
    stderr: { async write(chunk) { assert.fail(Buffer.from(chunk).toString()); } },
  };
  let charged = 0, copied = false;
  bindFileOutputBudget(context, sink => ({ async write(chunk) {
    copied = copy.mock.calls.some(call => call.this === chunk);
    copy.mock.restore();
    charged += chunk.byteLength;
    await sink.write(chunk);
  } }));
  try {
    assert.equal((await createSedCommand().execute(context)).exitCode, 0);
    assert.equal(charged, input.byteLength);
    assert.equal(copied, false, "single owned chunk was copied into a join buffer");
    assert.deepEqual(await readFuseFile(fs, "/input"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.bak"), input);
  } finally {
    copy.mock.restore();
    await fs.destroy();
  }
});

for (const program of ["s/tenant=blue/tenant=gold/", "s/tenant=blue/tenant=gold/;s/end/END/"]) {
  test(`sed in-place retains every byte across output buffer reuse: ${program}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const record = Buffer.concat([Buffer.from("tenant=blue tenant=blue é🌊\0"), Buffer.from(Array.from({ length: 256 }, (_, i) => i)), Buffer.from("end\r\n")]);
    const input = Buffer.concat([ ...Array.from({ length: 300 }, () => record), Buffer.from("tenant=blue end") ]);
    const expected = Buffer.from(input.toString("latin1").replaceAll("tenant=blue tenant=blue", "tenant=gold tenant=blue").replaceAll("tenant=blue end", "tenant=gold end").replaceAll("end", program.includes(";s/") ? "END" : "end"), "latin1");
    await writeFuseFile(fs, "/input", input);
    try {
      const result = await createSedCommand().execute({
        command: "sed", args: ["-i.bak", program, "/input"], cwd: "/", env: { LC_ALL: "C" }, fs,
        stdin: toByteSource(""), signal: new AbortController().signal,
        stdout: { async write() { assert.fail("unexpected stdout"); } },
        stderr: { async write(chunk) { assert.fail(Buffer.from(chunk).toString()); } },
      });
      assert.equal(result.exitCode, 0);
      assert.deepEqual(await readFuseFile(fs, "/input"), new Uint8Array(expected));
      assert.deepEqual(await readFuseFile(fs, "/input.bak"), new Uint8Array(input));
    } finally { await fs.destroy(); }
  });
}

for (const limit of [8191, 8192, 8193]) test(`sed in-place checks accumulated bytes against buffer limit ${limit}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const input = Buffer.from("a\n".repeat(4096));
  await writeFuseFile(fs, "/input", input);
  let stderr = "";
  try {
    const result = await createSedCommand({ maxBufferBytes: limit }).execute({
      command: "sed", args: ["-i.bak", "s/a/b/", "/input"], cwd: "/", env: {}, fs,
      stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write() { assert.fail("unexpected stdout"); } },
      stderr: { async write(chunk) { stderr += Buffer.from(chunk).toString(); } },
    });
    if (limit < input.length) {
      assert.notEqual(result.exitCode, 0);
      assert.match(stderr, /text buffer limit exceeded/);
      assert.deepEqual(await readFuseFile(fs, "/input"), new Uint8Array(input));
      assert.equal((await readFuseDirectory(fs, "/")).length, 1);
    } else {
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(Buffer.from(await readFuseFile(fs, "/input")).toString(), "b\n".repeat(4096));
      assert.deepEqual(await readFuseFile(fs, "/input.bak"), new Uint8Array(input));
    }
  } finally { await fs.destroy(); }
});

test("sed in-place output quota rejects publication without changing input or backup", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = Buffer.from("a\n".repeat(4096));
  await writeFuseFile(fs, "/input", input);
  await writeFuseFile(fs, "/input.bak", Buffer.from("previous"));
  const context: CommandContext = {
    command: "sed", args: ["-i.bak", "s/a/b/", "/input"], cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal, registerCleanup() {},
    stdout: { async write() {} }, stderr: { async write() {} },
  };
  let charged = 0;
  const failure = new Error("output quota exceeded");
  bindFileOutputBudget(context, sink => ({ async write(chunk) {
    charged += chunk.byteLength;
    if (charged > 8191) throw failure;
    await sink.write(chunk);
  } }));
  try {
    assert.notEqual((await createSedCommand().execute(context)).exitCode, 0);
    assert.equal(charged, input.length);
    assert.deepEqual(await readFuseFile(fs, "/input"), new Uint8Array(input));
    assert.equal(Buffer.from(await readFuseFile(fs, "/input.bak")).toString(), "previous");
  } finally { await fs.destroy(); }
});
