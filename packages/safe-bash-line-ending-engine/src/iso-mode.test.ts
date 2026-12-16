import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createLineEndingExecutor } from "./command.js";
import type { Direction } from "./internal.js";

async function run(direction: Direction, args: string[], input: number[], file = false, maxOutputBytes = Infinity) {
  const fs = createMemoryFuseFileSystem();
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  try {
    if (file) await writeFuseFile(fs, "/input", Uint8Array.from(input));
    const result = await createLineEndingExecutor(direction, { limits: { chunkSize: 1, maxOutputBytes } })({
      command: direction, args: [...args, ...(file ? ["-q", "-n", "input", "output"] : [])],
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() { for (const byte of input) yield Uint8Array.of(byte); } },
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
    });
    if (file && result.exitCode === 0) {
      assert.deepEqual([...await readFuseFile(fs, "/input")], input);
      stdout.push(await readFuseFile(fs, "/output"));
    }
    return { ...result, stdout: [...Buffer.concat(stdout)], stderr: Buffer.concat(stderr).toString() };
  } finally { await fs.destroy(); }
}

// Upstream manual: ISO mode maps DOS pages to Latin-1, replacing unmappable
// characters with dots. Explicit page flags also select ISO mode; CP437 is default.
for (const direction of ["dos2unix", "unix2dos"] as const) {
  const dos = direction === "dos2unix";
  for (const [page, encoded, latin] of [[437, 0x82, 0xe9], [850, 0x9b, 0xf8], [860, 0x84, 0xe3], [863, 0x84, 0xc2], [865, 0x9b, 0xf8], [1252, 0xe9, 0xe9]]) {
    for (const file of [false, true]) test(`${direction} -${page} converts ${file ? "VFS files" : "byte chunks"}`, async () => {
      assert.deepEqual(await run(direction, [`-${page}`], dos ? [encoded!, 13, 10] : [latin!, 10], file), {
        exitCode: 0, stdout: dos ? [latin!, 10] : [encoded!, 13, 10], stderr: "",
      });
    });
  }
  for (const args of [["-iso"], ["-c", "iso"], ["--convmode", "ISO"], ["-850", "-ascii", "-iso"]]) {
    test(`${direction} ${args.join(" ")} selects ISO mode`, async () => {
      assert.deepEqual(await run(direction, args, dos ? [0x82, 13, 10] : [0xe9, 10]), {
        exitCode: 0, stdout: dos ? [0xe9, 10] : [0x82, 13, 10], stderr: "",
      });
    });
  }
  test(`${direction} unmappable characters become dots`, async () => {
    assert.deepEqual(await run(direction, ["-437"], dos ? [0xb3, 13, 10] : [0xa4, 10]), {
      exitCode: 0, stdout: dos ? [46, 10] : [46, 13, 10], stderr: "",
    });
  });
  for (const args of [[], ["-iso", "-ascii"], ["-iso", "-c", "ascii"], ["-iso", "-7"], ["-iso", "-c", "7bit"]]) {
    test(`${direction} ${args.join(" ")} preserves neighboring modes`, async () => {
      const seven = args.includes("-7") || args.includes("7bit");
      assert.deepEqual(await run(direction, args, dos ? [0xe9, 13, 10] : [0xe9, 10]), {
        exitCode: 0, stdout: dos ? [seven ? 32 : 0xe9, 10] : [seven ? 32 : 0xe9, 13, 10], stderr: "",
      });
    });
  }
}

for (const direction of ["dos2unix", "unix2dos"] as const) {
  const dos = direction === "dos2unix";
  test(`${direction} ISO mode preserves BOM-marked UTF-8`, async () => {
    assert.deepEqual(await run(direction, ["-iso", "-r"], [0xef, 0xbb, 0xbf, 0xc3, 0xa9, ...(dos ? [13, 10] : [10])]), {
      exitCode: 0, stdout: [0xc3, 0xa9, ...(dos ? [10] : [13, 10])], stderr: "",
    });
  });
  test(`${direction} ISO mode preserves UTF-16 conversion`, async () => {
    assert.deepEqual(await run(direction, ["-iso", "-r"], [0xff, 0xfe, 65, 0, ...(dos ? [13, 0, 10, 0] : [10, 0])]), {
      exitCode: 0, stdout: [65, ...(dos ? [10] : [13, 10])], stderr: "",
    });
  });
  test(`${direction} ISO conversion observes output limits`, async () => {
    const result = await run(direction, ["-iso"], [0x82, 0x82, 0x82], false, 2);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stderr, `${direction}: output bytes limit exceeded\n`);
    assert.ok(result.stdout.length <= 2);
  });
  test(`${direction} ISO conversion reports the selected code page`, async () => {
    const result = await run(direction, ["-v", "-iso"], [65]);
    assert.deepEqual(result, { exitCode: 0, stdout: [65], stderr: `${direction}: active code page: 0\n${direction}: using code page 437.\n${direction}: Converted 0 out of 0 line breaks.\n` });
  });
}

test("ISO mode skips binary VFS input without replacing it", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const input = Uint8Array.of(0x82, 0, 13, 10);
    await writeFuseFile(fs, "/input", input);
    const result = await createLineEndingExecutor("dos2unix", {})({
      command: "dos2unix", args: ["-iso", "-q", "input"], fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} }, stdout: { async write() {} }, stderr: { async write() {} },
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input"), input);
  } finally { await fs.destroy(); }
});
