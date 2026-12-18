import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { fixtures } from "./fixtures.js";
import { run } from "./helpers.js";
import { evalSyncIconv } from "./index.js";

const args = ["-f", "UTF-8", "-t", "UTF-8"];

for (const operands of [["first", "second"], ["first", "-"], ["-", "second"]]) {
  test(`sync iconv preserves incomplete UTF-8 boundaries in ${operands.join(" ")}`, t => {
    const first = Buffer.from(fixtures.first!, "hex");
    const second = Buffer.from(fixtures.second!, "hex");
    const read = (path: string) => path === "first" ? first : second;
    const input = operands[0] === "-" ? first : second;
    const write = t.mock.fn(() => true);
    assert.equal(evalSyncIconv(input, [...args, "-o", "output", ...operands], read, write), undefined);
    assert.equal(write.mock.callCount(), 0);
    assert.equal(evalSyncIconv(input, [...args, ...operands], read), undefined);
  });
}

for (const operands of [["first", "second"], ["first", "-"], ["-", "second"]]) {
  test(`sync iconv converts independent ASCII inputs in ${operands.join(" ")}`, t => {
    const first = Uint8Array.of(65), second = Uint8Array.of(66);
    const read = (path: string) => path === "first" ? first : second;
    const input = operands[0] === "-" ? first : second;
    assert.deepEqual(evalSyncIconv(input, [...args, ...operands], read), Uint8Array.of(65, 66));
    const write = t.mock.fn(() => true);
    assert.deepEqual(evalSyncIconv(input, [...args, "-o", "output", ...operands], read, write), new Uint8Array());
    assert.equal(write.mock.callCount(), 1);
    assert.deepEqual(write.mock.calls[0]!.arguments, ["output", Uint8Array.of(65, 66)]);
  });
}

test("sync iconv retains complete UTF-8 file output and binary provenance fallback", t => {
  const read = () => Uint8Array.of(0xc3, 0xa9);
  const write = t.mock.fn(() => true);
  assert.deepEqual(evalSyncIconv(undefined, [...args, "-o", "output", "first", "second"], read, write), new Uint8Array());
  assert.deepEqual(write.mock.calls[0]!.arguments, ["output", Uint8Array.of(0xc3, 0xa9, 0xc3, 0xa9)]);
  assert.equal(evalSyncIconv(undefined, [...args, "first", "second"], read), undefined);
});

test("sync iconv applies the 16384-byte cap across operands before writing", t => {
  const first = new Uint8Array(8192).fill(65);
  let second = new Uint8Array(8192).fill(66);
  const read = (path: string) => path === "first" ? first : second;
  const write = t.mock.fn(() => true);
  assert.equal(evalSyncIconv(undefined, [...args, "first", "second"], read)?.length, 16384);
  second = new Uint8Array(8193).fill(66);
  assert.equal(evalSyncIconv(undefined, [...args, "-o", "output", "first", "second"], read, write), undefined);
  assert.equal(write.mock.callCount(), 0);
});

for (const later of ["second", "-"]) {
  test(`regular iconv stops on incomplete first input before ${later}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/first", Buffer.from(fixtures.first!, "hex"));
    await writeFuseFile(fs, "/second", Buffer.from(fixtures.second!, "hex"));
    const result = await run([...args, "first", later, "missing"], undefined, {}, {
      fs,
      stdin: { [Symbol.asyncIterator]() { assert.fail("must not consume later stdin"); } },
    });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdoutHex, "");
    assert.equal(Buffer.from(result.stderrHex, "hex").toString(), "iconv: incomplete character or shift sequence at end of buffer\n");
  });
}
