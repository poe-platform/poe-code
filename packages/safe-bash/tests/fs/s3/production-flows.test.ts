import { openFuseFile, readFuseDirectory, readFuseFile, readFuseFileStream, removeFusePath, setattrFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { agentCommands, Shell, MockS3Client, createS3FuseFileSystem } from "../../../src/index.js";
import { collectBytes, toByteSource } from "../../../src/contracts/io.js";
import { isFsError } from "../../../src/contracts/errors.js";
import { createS3Transport } from "../../../src/fs/s3/index.js";

const bytes = (value: string) => new TextEncoder().encode(value);

test("root agentCommands supports S3 reads, stdin gzip, same-view move and touch", async () => {
  const transport = new MockS3Client({ buckets: ["tools"] });
  const fs = createS3FuseFileSystem({ transport, bucket: "tools" });
  const shell = new Shell({ fs });
  shell.use(agentCommands());
  try {
    await writeFuseFile(fs, "/input", bytes("hello\n"));
    const result = await shell.exec("cat /input && sha256sum /input && gzip -c < /input > /input.gz && gzip -dc < /input.gz && touch /input");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, `hello\n${createHash("sha256").update("hello\n").digest("hex")}  /input\nhello\n`);
    assert.deepEqual(gunzipSync(await readFuseFile(fs, "/input.gz")), Buffer.from("hello\n"));
    const moved = await shell.exec("mv /input /moved && touch /moved");
    assert.equal(moved.exitCode, 0, moved.stderr);
    assert.equal(moved.stderr, "");
    assert.equal(moved.stdout, "");
    assert.deepEqual(await readFuseFile(fs, "/moved"), bytes("hello\n"));
    await assert.rejects(statFusePath(fs, "/input"), error => isFsError(error, "ENOENT"));
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => [new TextDecoder().decode(entry.name), entry.type]), [["input.gz", "file"], ["moved", "file"]]);
  } finally { await shell.dispose(); }
});

test("stream transport serves sequential reads and conditional publication beyond the buffered budget", async context => {
  const transport = new MockS3Client({ buckets: ["tools"] });
  const fs = createS3FuseFileSystem({ transport, bucket: "tools", maxReadBytes: 2, maxStreamBytes: 10 });
  await transport.putObject({ Bucket: "tools", Key: "input", Body: bytes("0123456789") });
  context.mock.method(transport, "getObject", () => assert.fail("unexpected buffered GET"));
  context.mock.method(transport, "putObject", () => assert.fail("unexpected buffered PUT"));
  await assert.rejects(readFuseFile(fs, "/input", { maxBytes: 2 }), error => isFsError(error, "EFBIG"));
  const held = await openFuseFile(fs, "/input", { flag: "r" });
  try {
    assert.equal((await fs.fileInfo!(held.ino, held.fh)).seekable, false);
    await assert.rejects(fs.read(held.ino, held.fh, 3n, 2), { code: "ESPIPE" });
    assert.deepEqual(await fs.read(held.ino, held.fh, 0n, 3), bytes("012"));
    const chunks = [];
    for (const [offset, length] of [[3n, 2], [5n, 2], [7n, 1]] as const) {
      chunks.push(await fs.read(held.ino, held.fh, offset, length));
    }
    assert.deepEqual(chunks.map(chunk => chunk.length), [2, 2, 1]);
    assert.deepEqual(Buffer.concat(chunks), Buffer.from("34567"));
    chunks[0]!.fill(255);
  } finally { await held.release(); }
  assert.deepEqual(await collectBytes(readFuseFileStream(fs, "/input"), { maxBytes: 10 }), bytes("0123456789"));
  const streamed = await fs.publish!(fs.root, bytes("streamed"), toByteSource(bytes("abcdefghij")), { expected: null });
  await fs.forget(streamed.ino, 1);
  assert.deepEqual(await collectBytes(readFuseFileStream(fs, "/streamed"), { maxBytes: 10 }), bytes("abcdefghij"));
});

test("buffered transports read complete objects and enforce the writable snapshot budget", async context => {
  const client = new MockS3Client({ buckets: ["tools"] });
  const transport = createS3Transport(client, { ...client.capabilities, streamingRead: false, streamingWrite: false });
  context.mock.method(client, "getObjectStream", () => assert.fail("unexpected streaming GET"));
  context.mock.method(client, "putObjectStream", () => assert.fail("unexpected streaming PUT"));
  const fs = createS3FuseFileSystem({ transport, bucket: "tools", maxReadBytes: 4 });
  await writeFuseFile(fs, "/input", bytes("1234"));
  assert.deepEqual(await readFuseFile(fs, "/input"), bytes("1234"));
  await client.putObject({ Bucket: "tools", Key: "large", Body: bytes("12345") });
  await assert.rejects(openFuseFile(fs, "/large", { flag: "a" }), { code: "EFBIG" });
  assert.deepEqual((await client.getObject({ Bucket: "tools", Key: "large" })).Body, bytes("12345"));
});

test("timestamps persist in object metadata and truncate preserves bytes and padding", async () => {
  const transport = new MockS3Client({ buckets: ["tools"] });
  const fs = createS3FuseFileSystem({ transport, bucket: "tools" });
  await writeFuseFile(fs, "/input", bytes("abcdef"));
  await setattrFusePath(fs, "/input", { atimeNs: 1_234_000_000n, mtimeNs: 5_678_000_000n });
  const reopened = createS3FuseFileSystem({ transport, bucket: "tools" });
  assert.equal((await statFusePath(reopened, "/input")).atimeNs, 1_234_000_000n);
  assert.equal((await statFusePath(reopened, "/input")).mtimeNs, 5_678_000_000n);
  await setattrFusePath(reopened, "/input", { size: 3n });
  assert.deepEqual(await readFuseFile(reopened, "/input"), bytes("abc"));
  await setattrFusePath(reopened, "/input", { size: 5n });
  assert.deepEqual(await readFuseFile(reopened, "/input"), new Uint8Array([97, 98, 99, 0, 0]));
  assert.notEqual((await statFusePath(reopened, "/input")).mtimeNs, 5_678_000_000n);
});

test("root named-file gzip uses native retained S3 reads for file and stdout outputs", async () => {
  for (const decompress of [false, true]) {
    const transport = new MockS3Client({ buckets: ["tools"] });
    const fs = createS3FuseFileSystem({ transport, bucket: "tools" });
    const shell = new Shell({ fs });
    shell.use(agentCommands());
    try {
      await writeFuseFile(fs, "/input", bytes("hello\n"));
      if (decompress) {
        const prepared = await shell.exec("gzip -c < /input > /input.gz");
        assert.equal(prepared.exitCode, 0, prepared.stderr);
        assert.deepEqual(gunzipSync(await readFuseFile(fs, "/input.gz")), Buffer.from("hello\n"));
        await removeFusePath(fs, "/input");
      }
      const source = decompress ? "/input.gz" : "/input";
      const destination = decompress ? "/input" : "/input.gz";
      const sourceBytes = await readFuseFile(fs, source);
      for (const command of [decompress ? "gzip -dk /input.gz" : "gzip -k /input", decompress ? "gzip -dc /input.gz" : "gzip -c /input"]) {
        const requestCount = transport.requests.length;
        const result = await shell.exec(command);
        const commandRequests = transport.requests.slice(requestCount);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.ok(commandRequests.some(request => request.operation === "getObject"));
        assert.deepEqual(await readFuseFile(fs, source), sourceBytes);
        if (command.includes("-dc")) assert.equal(result.stdout, "hello\n");
        else if (command.includes("-c")) assert.deepEqual(gunzipSync(result.stdoutBytes), Buffer.from("hello\n"));
        else assert.equal(result.stdout, "");
        const output = await readFuseFile(fs, destination);
        assert.deepEqual(decompress ? Buffer.from(output) : gunzipSync(output), Buffer.from("hello\n"));
        assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["input", "input.gz"]);

      }
    } finally {
      await shell.dispose();
    }
  }
});

test("gzip refuses unsupported conditional S3 source deletion before overwriting output", async () => {
  const service = new MockS3Client({ buckets: ["tools"] });
  const transport = createS3Transport(service, { ...service.capabilities, conditionalDelete: false });
  const fs = createS3FuseFileSystem({ transport, bucket: "tools" });
  await writeFuseFile(fs, "/input", bytes("source"));
  await writeFuseFile(fs, "/input.gz", bytes("previous"));
  const offset = service.requests.length;
  const shell = new Shell({ fs }).use(agentCommands());
  try {
    const result = await shell.exec("gzip -f /input");
    assert.equal(result.exitCode, 1);
    const requests = service.requests.slice(offset);
    assert.deepEqual(await readFuseFile(fs, "/input.gz"), bytes("previous"));
    assert.match(result.stderr, /conditional source removal unavailable/u);
    assert.ok(requests.every(request => ["headObject", "listObjectsV2"].includes(request.operation)));
    assert.deepEqual(await readFuseFile(fs, "/input"), bytes("source"));
    assert.deepEqual(await readFuseFile(fs, "/input.gz"), bytes("previous"));
  } finally { await shell.dispose(); }
});
