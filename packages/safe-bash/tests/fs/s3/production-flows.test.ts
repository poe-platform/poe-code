import { readFuseDirectory, readFuseFile, readFuseFileStream, removeFusePath, setattrFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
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
  const shell = new Shell({ fs: fs });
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
    assert.deepEqual(await readFuseDirectory(fs, "/"), ["input.gz", "moved"].map(name => ({ name, type: "file" })));
    assert.equal(fs.capabilities.atomicRename, false);
  } finally { await shell.dispose(); }
});

test("stream transport reads ranges beyond the buffered budget without eager body materialization", async () => {
  const transport = new MockS3Client({ buckets: ["tools"] });
  const fs = createS3FuseFileSystem({ transport, bucket: "tools", maxReadBytes: 2, maxStreamBytes: 10 });
  await writeFuseFile(fs, "/input", bytes("0123456789"));
  await assert.rejects(readFuseFile(fs, "/input"), error => isFsError(error, "EFBIG"));
  assert.ok(fs.readStream);
  const chunks: Uint8Array[] = [];
  for await (const chunk of readFuseFileStream(fs, "/input", { start: 3, endExclusive: 8, chunkSize: 2 })) chunks.push(chunk);
  assert.deepEqual(chunks.map(chunk => chunk.length), [2, 2, 1]);
  assert.deepEqual(await collectBytes((async function* () { yield* chunks; })(), { maxBytes: 5 }), bytes("34567"));
  chunks[0]!.fill(255);
  assert.deepEqual(await collectBytes(readFuseFileStream(fs, "/input"), { maxBytes: 10 }), bytes("0123456789"));
  assert.ok(fs.writeStream);
  await writeFuseFile(fs, "/streamed", toByteSource(bytes("abcdefghij")), { flag: "wx" });
  assert.deepEqual(await collectBytes(readFuseFileStream(fs, "/streamed"), { maxBytes: 10 }), bytes("abcdefghij"));
});

test("legacy buffered transports expose no misleading stream methods", async () => {
  const client = new MockS3Client({ buckets: ["tools"] });
  const fs = createS3FuseFileSystem({ transport: createS3Transport(client), bucket: "tools", maxReadBytes: 4 });
  assert.equal(fs.capabilities.streamingRead, false);
  assert.equal(fs.capabilities.streamingWrite, false);
  assert.equal(fs.readStream, undefined);
  assert.equal(fs.writeStream, undefined);
  await writeFuseFile(fs, "/input", bytes("1234"));
  assert.deepEqual(await readFuseFile(fs, "/input"), bytes("1234"));
});

test("timestamps persist in object metadata and truncate preserves bytes and padding", async () => {
  const transport = new MockS3Client({ buckets: ["tools"] });
  const fs = createS3FuseFileSystem({ transport, bucket: "tools" });
  await writeFuseFile(fs, "/input", bytes("abcdef"));
  await setattrFusePath(fs, "/input", {atimeNs:BigInt(1234)*1000000n,mtimeNs:BigInt(5678)*1000000n});
  const reopened = createS3FuseFileSystem({ transport, bucket: "tools" });
  assert.equal((await statFusePath(reopened, "/input")).atimeMs, 1234);
  assert.equal((await statFusePath(reopened, "/input")).mtimeMs, 5678);
  await setattrFusePath(reopened, "/input", { size: BigInt(3) });
  assert.deepEqual(await readFuseFile(reopened, "/input"), bytes("abc"));
  await setattrFusePath(reopened, "/input", { size: BigInt(5) });
  assert.deepEqual(await readFuseFile(reopened, "/input"), new Uint8Array([97, 98, 99, 0, 0]));
  assert.notEqual((await statFusePath(reopened, "/input")).mtimeMs, 5678);
});

test("root named-file gzip uses native retained S3 reads for file and stdout outputs", async () => {
  for (const decompress of [false, true]) {
    const transport = new MockS3Client({ buckets: ["tools"] });
    const fs = createS3FuseFileSystem({ transport, bucket: "tools" });
    const shell = new Shell({ fs: fs });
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
        assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => entry.name), ["input", "input.gz"]);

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
  const shell = new Shell({ fs: fs }).use(agentCommands());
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
