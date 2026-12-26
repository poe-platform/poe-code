import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError, type ByteSource } from "safe-bash-contracts";
import { classify } from "./classify.js";
import { fixtures } from "./fixtures.js";
import { proxyFs, run } from "./helpers.js";

const png = fixtures.find(value => value.name === "png")!;
const pdf = fixtures.find(value => value.name === "pdf")!;
const signatures = fixtures.filter(value => ["png", "pdf", "gif", "jpeg", "tiff", "webp", "bmp-header"].includes(value.name))
  .map(value => {
    const bytes = Buffer.alloc(Math.max(33, value.bytes.length));
    bytes.set(value.bytes);
    return { ...value, bytes };
  });

test("fixed binary signature backing reads stop within one bounded chunk regardless of payload size", async () => {
  for (const specimen of signatures) {
    for (const length of [660479, 4195716]) {
      const bytes = Buffer.alloc(length);
      bytes.set(specimen.bytes);
      const memory = createMemoryFuseFileSystem();
      await writeFuseFile(memory, "/input", bytes);
      let readBytes = 0, reads = 0, releases = 0;
      let signal: AbortSignal | undefined;
      const fs = proxyFs(memory, {
        async read(...args: Parameters<typeof memory.read>) {
          reads++;
          signal = args[4]?.signal;
          const chunk = await memory.read(...args);
          readBytes += chunk.length;
          return chunk;
        },
        async release(...args: Parameters<typeof memory.release>) {
          releases++;
          await memory.release(...args);
        },
      });
      const result = await run(["-b", "--mime-type", "/input"], {}, { fs });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, `${specimen.mime}\n`);
      assert.ok(readBytes <= 16384, `${specimen.name}: read ${readBytes} of ${length} bytes`);
      assert.equal(reads, 1);
      assert.equal(releases, 1);
      assert.equal(signal?.aborted, true);
    }
  }
});

test("split and reused stdin chunks close after a decisive signature; repeated stdin stays empty", async () => {
  for (const specimen of signatures) {
    let returned = false, bytesRead = 0;
    const stdin = (async function* () {
      const scratch = Buffer.alloc(3);
      try {
        for (let offset = 0; offset < specimen.bytes.length; offset += 3) {
          const length = Math.min(3, specimen.bytes.length - offset);
          scratch.set(specimen.bytes.subarray(offset, offset + length));
          bytesRead += length;
          yield scratch.subarray(0, length);
          scratch.fill(255);
        }
        throw new Error("read beyond the decisive prefix");
      } finally { returned = true; }
    })();
    const result = await run(["-bi", "-", "-"], {}, { stdin });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, `${specimen.mime}; charset=binary\napplication/x-empty; charset=binary\n`);
    assert.ok(bytesRead <= 33);
    assert.equal(returned, true);
  }
});

test("short, truncated, and invalid binary signatures retain complete classification", async () => {
  const invalidPng = Buffer.from(png.bytes);
  invalidPng.writeUInt32BE(0, 16);
  const samples = [invalidPng, Buffer.from("%PDF-3.0\n"), Buffer.from("%PDF-1.7x"), pdf.bytes.subarray(0, 9)];
  for (const [name, offset, value] of [
    ["gif", 6, 0], ["gif", 8, 0], ["jpeg", 3, 191], ["jpeg", 3, 255],
    ["tiff", 2, 0], ["webp", 4, 0], ["webp", 12, 0], ["bmp-header", 14, 0],
  ] as const) {
    const invalid = Buffer.from(signatures.find(specimen => specimen.name === name)!.bytes);
    invalid[offset] = value;
    samples.push(invalid);
  }
  for (const specimen of signatures) {
    for (let size = 0; size < 33; size++) samples.push(specimen.bytes.subarray(0, size));
  }
  for (const bytes of samples) {
    let ended = false;
    const stdin = (async function* () { yield bytes; ended = true; })();
    const result = await run(["-bi", "-"], {}, { stdin });
    const expected = classify(bytes, true);
    assert.equal(result.stdout, `${bytes.length ? expected.mime : "application/x-empty"}; charset=${expected.encoding}\n`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(ended, true);
  }
});

test("late text, JSON, CSV, ZIP Office entries and PE offsets still require further reads", async () => {
  const zip = Buffer.alloc(20080);
  zip.set([80, 75, 3, 4]);
  zip.writeUInt32LE(20000, 18);
  zip.writeUInt16LE(1, 26);
  zip.write("x", 30);
  zip.set([80, 75, 3, 4], 20031);
  zip.writeUInt16LE("word/document.xml".length, 20031 + 26);
  zip.write("word/document.xml", 20031 + 30);
  const pe = Buffer.alloc(20024);
  pe.write("MZ");
  pe.writeUInt32LE(20000, 60);
  pe.write("PE\0\0", 20000);
  const cases = [
    [Buffer.from("<svg>" + " ".repeat(20000) + "\0"), "application/octet-stream"],
    [Buffer.from("plain text ".repeat(2000) + "\0"), "application/octet-stream"],
    [Buffer.from('{"text":"' + "x".repeat(20000) + '"}'), "application/json"],
    [Buffer.from("a,b\n".repeat(5000) + "one column\n"), "text/plain"],
    [zip, "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
    [pe, "application/vnd.microsoft.portable-executable"],
  ] as const;
  for (const [bytes, mime] of cases) {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/input", bytes);
    const result = await run(["-b", "--mime-type", "/input"], {}, { fs: memory });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, `${mime}\n`);
  }
});

test("explicit sniff, chunk and shared input limits remain enforced for fixed signatures", async () => {
  const memory = createMemoryFuseFileSystem();
  for (const specimen of signatures) {
    await writeFuseFile(memory, "/input", specimen.bytes);
    for (const maxSniffBytes of [1, 8, 32, 33]) {
      const result = await run(["-bi", "/input"], { limits: { maxSniffBytes } }, { fs: memory });
      const expected = classify(specimen.bytes.subarray(0, maxSniffBytes), false);
      assert.equal(result.stdout, `${expected.mime}; charset=${expected.encoding}\n`);
      assert.equal(result.exitCode, 0, result.stderr);
    }
    const result = await run(["-bi", "/input", "/input"], {
      limits: { maxChunkBytes: 3, maxInputBytes: 33 },
    }, { fs: memory });
    assert.equal(result.stdout, `${specimen.mime}; charset=binary\n`);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /input limit/);
  }
});

test("input failures before a decisive signature remain errors", async () => {
  const failure = new FsError("EACCES", { message: "signature read failed" });
  for (const specimen of signatures) {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/input", specimen.bytes);
    const fs = proxyFs(memory, { async read(_ino: unknown, _fh: unknown, offset: bigint) {
      if (offset === 0n) return specimen.bytes.subarray(0, 4);
      throw failure;
    } });
    const result = await run(["/input"], {}, { fs });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /signature read failed/);
  }
});

test("early completion preserves stream return errors", async () => {
  for (const specimen of signatures) {
    const failure = new Error("signature stream return failed");
    let reads = 0;
    const stdin: ByteSource = { [Symbol.asyncIterator]() { return {
      async next() { return { done: reads++ > 0, value: specimen.bytes }; },
      async return() { throw failure; },
    }; } };
    await assert.rejects(run(["--mime-type", "-"], {}, { stdin }), error => error === failure);
  }
});

test("early completion aborts retained reads before release and only suppresses its own cancellation", async () => {
  for (const specimen of signatures) {
    for (const cleanupFailure of [undefined, new FsError("EIO", { message: "signature release failed" })]) {
      const memory = createMemoryFuseFileSystem();
      await writeFuseFile(memory, "/input", specimen.bytes);
      let signal: AbortSignal | undefined;
      const fs = proxyFs(memory, {
        async read(...args: Parameters<typeof memory.read>) {
          signal = args[4]?.signal;
          return memory.read(...args);
        },
        async release(...args: Parameters<typeof memory.release>) {
          assert.equal(signal?.aborted, true);
          await memory.release(...args);
          throw cleanupFailure ?? signal!.reason;
        },
      });
      const result = await run(["-bi", "/input"], {}, { fs });
      assert.equal(result.exitCode, cleanupFailure ? 1 : 0);
      assert.equal(result.stdout, cleanupFailure ? "" : `${specimen.mime}; charset=binary\n`);
      if (cleanupFailure) assert.match(result.stderr, /signature release failed/);
    }
  }
});

test("external cancellation during early stream cleanup keeps its identity", async () => {
  for (const specimen of signatures) {
    const controller = new AbortController();
    const reason = new Error("cancel signature cleanup");
    let reads = 0;
    const stdin: ByteSource = { [Symbol.asyncIterator]() { return {
      async next() { return { done: reads++ > 0, value: specimen.bytes }; },
      async return() { controller.abort(reason); return { done: true, value: undefined }; },
    }; } };
    await assert.rejects(run(["--mime-type", "-"], {}, { stdin, signal: controller.signal }), error => error === reason);
  }
});
