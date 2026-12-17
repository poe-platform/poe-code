import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, resolveFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { files, run } from "./test-helpers.js";

// GNU split opens named FIFOs/devices like other operands. Model their byte
// transport in memory, with zero metadata size and no truncation support.
for (const type of ["fifo", "character", "file"] as const) {
  test(`split reads a named ${type} through EOF`, async t => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input", Buffer.from("abcd"));
    const lookup = fs.lookup, open = fs.open;
    t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
      const entry = await lookup(...args);
      return { ...entry, attr: { ...entry.attr, type, size: 0n } };
    });
    const opened: Parameters<typeof open>[1][] = [];
    t.mock.method(fs, "open", (...args: Parameters<typeof open>) => {
      opened.push(args[1]);
      const { special: ignoredSpecial, ...options } = args[1] ?? {};
      return open(args[0], options);
    });
    const result = await run(["-b", "2", "/input"], "", {}, { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.equal(opened[0]?.special, type === "character" ? "character" : undefined);
    assert.deepEqual(await files(fs), { input: "61626364", xaa: "6162", xab: "6364" });
  });

  test(`split writes an existing ${type} without truncating streams`, async t => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/xaa", Buffer.from("old tail"));
    const target = await resolveFusePath(fs, "/xaa");
    const lookup = fs.lookup, open = fs.open, setattr = fs.setattr!;
    t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
      const entry = await lookup(...args);
      return entry.ino === target.ino ? { ...entry, attr: { ...entry.attr, type } } : entry;
    });
    const opened: Parameters<typeof open>[1][] = [];
    t.mock.method(fs, "open", (...args: Parameters<typeof open>) => {
      opened.push(args[1]);
      const { special: ignoredSpecial, ...options } = args[1] ?? {};
      return open(args[0], options);
    });
    assert.ok(fs.setattr);
    let truncations = 0;
    fs.setattr = (...args: Parameters<typeof setattr>) => {
      truncations++;
      assert.equal(type, "file", "streams must not be truncated");
      return setattr(...args);
    };
    const result = await run(["-b", "2"], "abcd", {}, { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.equal(truncations, type === "file" ? 1 : 0);
    assert.equal(opened[0]?.special, type === "character" ? "character" : undefined);
    assert.equal(Buffer.from(await readFuseFile(fs, "/xab")).toString(), "cd");
    // The backing bytes expose accidental truncation without requiring host I/O.
    t.mock.restoreAll();
    assert.equal(Buffer.from(await readFuseFile(fs, "/xaa")).toString(), type === "file" ? "ab" : "abd tail");
  });
}

test("split reads virtual /dev/null and limits virtual /dev/zero", async () => {
  const { createDeviceFuseFileSystem } = await import("@poe-code/safe-fs/runtime-core");
  const fs = createDeviceFuseFileSystem(createMemoryFuseFileSystem());
  const empty = await run(["/dev/null"], "", {}, { fs });
  assert.equal(empty.exitCode, 0, empty.stderr);
  assert.equal(empty.stdout, "");
  assert.deepEqual(await files(fs), {});
  const bounded = await run(["-b", "2", "/dev/zero"], "", { limits: { maxInputBytes: 4, maxChunkBytes: 2 } }, { fs });
  assert.equal(bounded.exitCode, 1);
  assert.match(bounded.stderr, /input limit exceeded/);
  assert.deepEqual(await files(fs), { xaa: "0000", xab: "0000" });
});
