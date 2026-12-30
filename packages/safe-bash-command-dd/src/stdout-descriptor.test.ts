import assert from "node:assert/strict";
import test from "node:test";
import { bytes, run } from "./helpers.js";

for (const input of ["", "XY"]) test(`stdout append mode survives dd with ${input.length} input bytes`, async () => {
  let contents = bytes("abcdefgh");
  let position = 2;
  let append = false;
  const stdoutFile = {
    path: "/output",
    get position() { return BigInt(position); },
    async seek(offset: bigint) { position = Number(offset); },
    enableAppend() { append = true; },
  };
  const stdout = { async write(chunk: Uint8Array) {
    if (append) position = contents.length;
    const next = new Uint8Array(Math.max(contents.length, position + chunk.length));
    next.set(contents);
    next.set(chunk, position);
    contents = next;
    position += chunk.length;
  } };
  const result = await run(["bs=2", "seek=1", "conv=notrunc", "oflag=append", "status=none"], bytes(input), { stdout, stdoutFile });
  assert.deepEqual(result, { exitCode: 0, stdout: bytes(""), stderr: "" });
  await stdout.write(bytes("Z"));
  assert.deepEqual(contents, bytes(`abcdefgh${input}Z`));
  assert.equal(position, contents.length);
});

test("a stdout pathname without append capability cannot silently overwrite", async () => {
  const result = await run(["oflag=append", "status=none"], bytes("X"), { stdoutFile: { path: "/output" } });
  assert.equal(result.exitCode, 1);
  assert.deepEqual(result.stdout, bytes(""));
  assert.match(result.stderr, /append: Operation not supported/);
});

for (const start of [0, 2]) test(`stdout seek preserves the prefix and starts at retained position ${start}`, async () => {
  const contents = bytes("abcdefgh");
  let position = start;
  let writes = 0;
  const stdoutFile = {
    path: "/output", seekable: true,
    get position() { return BigInt(position); },
    async seek(offset: bigint) { position = Number(offset); },
  };
  const stdout = { async write(chunk: Uint8Array) { writes++; contents.set(chunk, position); position += chunk.length; } };
  const result = await run(["bs=1", "seek=2", "conv=notrunc", "status=none"], bytes("XY"), { stdout, stdoutFile });
  assert.deepEqual(result, { exitCode: 0, stdout: bytes(""), stderr: "" });
  assert.deepEqual(contents, bytes(start === 0 ? "abXYefgh" : "abcdXYgh"));
  assert.equal(position, start + 4);
  assert.equal(writes, 2);
  await stdout.write(bytes("Z"));
  assert.deepEqual(contents, bytes(start === 0 ? "abXYZfgh" : "abcdXYZh"));
});

for (const conversion of ["fsync", "fdatasync"]) for (const count of [0, 1]) {
  test(`borrowed stdout ${conversion} synchronizes after ${count} records`, async () => {
    const events: (string | boolean)[] = [];
    const stdoutFile = { path: "/output", async sync(dataOnly: boolean) { events.push(dataOnly); } };
    const result = await run(["bs=1", `count=${count}`, `conv=${conversion}`, "status=none"], bytes("X"), {
      stdoutFile, stdout: { async write(chunk) { events.push(new TextDecoder().decode(chunk)); } },
    });
    assert.deepEqual(result, { exitCode: 0, stdout: bytes(""), stderr: "" });
    assert.deepEqual(events, [...(count ? ["X"] : []), conversion === "fdatasync"]);
  });
}

test("a pathname without a retained seek capability cannot simulate seek by writing zeros", async () => {
  const result = await run(["bs=1", "seek=2", "status=none"], bytes("X"), { stdoutFile: { path: "/output" } });
  assert.equal(result.exitCode, 1);
  assert.deepEqual(result.stdout, bytes(""));
  assert.match(result.stderr, /Illegal seek/);
});
