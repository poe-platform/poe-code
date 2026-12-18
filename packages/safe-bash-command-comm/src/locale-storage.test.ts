import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { FsError, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createCommCommand } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);

async function run(left: Uint8Array, right: Uint8Array, options: {
 args?: string[]; locale?: string; denyAt?: number; abortAt?: number; failOutput?: boolean;
} = {}) {
 const fs = createMemoryFuseFileSystem();
 await writeFuseFile(fs, "/left", left);
 await writeFuseFile(fs, "/right", right);
 const controller = new AbortController();
 const reason = new Error("cancel comm");
 let live = 0, peak = 0, reservations = 0, released = 0, decodedBytes = 0;
 const liveAtDecode: number[] = [], stdout: number[] = [], stderr: number[] = [];
 const OriginalDecoder = TextDecoder;
 globalThis.TextDecoder = class extends OriginalDecoder {
  override decode(...args: Parameters<TextDecoder["decode"]>) {
   if (this.fatal && this.ignoreBOM) {
    decodedBytes += args[0]?.byteLength ?? 0;
    liveAtDecode.push(live);
   }
   return super.decode(...args);
  }
 };
 const memoryBudget: NonNullable<CommandContext["memoryBudget"]> = { reserve(bytes) {
  reservations++;
  if (reservations === options.denyAt) throw new FsError("ENOMEM");
  live += bytes;
  peak = Math.max(peak, live);
  if (reservations === options.abortAt) controller.abort(reason);
  let active = true;
  return () => { assert.ok(active, "release only once"); active = false; live -= bytes; released++; };
 } };
 try {
  const result = await createCommCommand().execute({
   command: "comm", args: [...(options.args ?? ["--nocheck-order", "-123"]), "/left", "/right"],
   cwd: "/", env: { LC_ALL: options.locale ?? "en_US.utf8" }, fs,
   stdin: toByteSource(""), signal: controller.signal, memoryBudget,
   stdout: { async write(bytes) { if (options.failOutput) throw new FsError("EIO"); stdout.push(...bytes); } },
   stderr: { async write(bytes) { stderr.push(...bytes); } },
  });
  return { exitCode: result.exitCode, stdout, stderr: new TextDecoder().decode(Uint8Array.from(stderr)),
   decodedBytes, liveAtDecode, reservations, released, peak };
 } catch (error) {
  assert.equal(error, reason);
  assert.ok(options.abortAt);
  return undefined;
 } finally {
  globalThis.TextDecoder = OriginalDecoder;
  assert.equal(live, 0, "all locale storage released on every exit");
 }
}

for (const size of [256, 512]) {
 for (const rows of [16, 32]) {
  test(`comm decodes retained locale records once: ${size} bytes / ${rows} rows`, async () => {
   const result = (await run(encode("z".repeat(size) + "\n"), encode("a\n".repeat(rows))))!;
   assert.equal(result.exitCode, 0);
   assert.deepEqual(result.stdout, []);
   assert.equal(result.stderr, "");
   assert.equal(result.decodedBytes, size + rows);
   assert.ok(result.liveAtDecode.every(bytes => bytes > 0), "reserve before decoding");
   assert.equal(result.reservations, rows + 4);
   assert.equal(result.released, result.reservations);
  });
 }
}

test("comm retires locale storage as records advance, including strict-order comparisons", async () => {
 const peaks: number[] = [];
 for (const count of [16, 128]) {
  const result = (await run(encode("z\n"), encode("a\n".repeat(count)), { args: ["--check-order", "-123"] }))!;
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.decodedBytes, count + 1);
  assert.equal(result.reservations, count + 4);
  assert.equal(result.released, result.reservations);
  peaks.push(result.peak);
 }
 assert.ok(peaks[0]! > 0);
 assert.equal(peaks[1]! - peaks[0]!, (128 - 16) * 2, "only the larger input chunk increases peak storage");
});

test("comm caches malformed UTF-8 and NUL portions without changing common bytes", async () => {
 const left = Uint8Array.of(0xff, 0, 97, 10);
 const right = Uint8Array.from(Array.from({ length: 16 }, () => [0xfe, 0, 97, 10]).flat());
 const result = (await run(left, right, { args: ["--check-order", "-12"] }))!;
 assert.equal(result.exitCode, 0);
 assert.equal(result.stderr, "");
 assert.deepEqual(result.stdout, [0xfe, 0, 97, 10]);
 assert.equal(result.decodedBytes, 17 * 5, "one full attempt and two valid-byte decodes per record");
 assert.equal(result.reservations, 21);
 assert.ok(result.liveAtDecode.every(bytes => bytes > 0));
});

test("comm releases locale storage on strict order failure", async () => {
 const result = (await run(encode("z\na\n"), encode("z\n"), { args: ["--check-order", "-123"] }))!;
 assert.equal(result.exitCode, 1);
 assert.equal(result.stderr, "comm: file 1 is not in sorted order\n");
 assert.equal(result.reservations, 6);
 assert.equal(result.released, result.reservations);
});

// The output buffer and two input chunks are admitted before locale decoding.
for (const denyAt of [4, 5, 6]) {
 test(`comm rejects locale allocation ${denyAt} before decoding it`, async () => {
  const result = (await run(encode("z\n"), encode("a\na\n"), { args: ["--check-order", "-123"], denyAt }))!;
  assert.equal(result.exitCode, 1);
  assert.equal(result.reservations, denyAt);
  assert.equal(result.decodedBytes, denyAt - 4);
  assert.equal(result.released, denyAt - 1);
 });
}

test("comm releases locale storage on cancellation", async () => {
 assert.equal(await run(encode("z\n"), encode("a\na\n"), { abortAt: 5 }), undefined);
});

test("comm releases locale storage on output failure", async () => {
 const result = (await run(encode("z\n"), encode("a\n"), { args: [], failOutput: true }))!;
 assert.equal(result.exitCode, 1);
 assert.equal(result.reservations, 6);
 assert.equal(result.released, result.reservations);
});

for (const locale of ["C", "POSIX", "C.utf8", "en_US.unknown-encoding"]) {
 test(`comm avoids locale preparation in ${locale}`, async () => {
  const result = (await run(encode("z\n"), encode("a\n"), { locale, denyAt: 4 }))!;
  assert.equal(result.exitCode, 0);
  assert.equal(result.decodedBytes, 0);
  assert.equal(result.reservations, 3);
 });
}

for (const malformed of [false, true]) {
 test(`comm reuses retained NUL portions with malformed=${malformed}`, async () => {
  const record = malformed ? Uint8Array.of(97, 0, 122, 0xff) : encode("a\0z");
  const left = Uint8Array.from([...record, 10]);
  const result = (await run(left, encode("a\0b\n".repeat(32)), { args: ["--check-order", "-123"] }))!;
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.deepEqual(result.stdout, []);
  assert.equal(result.decodedBytes, record.length + (malformed ? 3 : 0) + 3 * 32);
  assert.equal(result.reservations, 36);
  assert.equal(result.released, result.reservations);
 });
}

test("comm reuses Latin-1 representations and preserves raw common bytes", async () => {
 const result = (await run(Uint8Array.of(0xe9, 10), Uint8Array.of(0xe9, 10), {
  args: ["--check-order", "-12"], locale: "en_US.ISO-8859-1",
 }))!;
 assert.equal(result.exitCode, 0);
 assert.equal(result.stderr, "");
 assert.deepEqual(result.stdout, [0xe9, 10]);
 assert.equal(result.reservations, 6);
 assert.equal(result.released, result.reservations);
});
