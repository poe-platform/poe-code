import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { run } from "./test-helpers.js";

// hexdump(1): each nonblank, noncomment line is a separate format string.
const hex = '2/1 "%02x" "\\n"';
const chars = '2/1 "%c" "\\n"';
const input = Buffer.from("ABCD");

for (const args of [["-f", "layout"], ["-flayout"], ["--format-file", "layout"], ["--format-file=layout"]]) {
  test(`format files accept ${args.join(" ")} and independent layouts`, async () => {
    const fs = createMemoryFuseFileSystem();
    const contents = new TextEncoder().encode(`\n  # two layouts\n\t\r\n${hex}\n${chars}`);
    await writeFuseFile(fs, "/layout", contents);
    assert.deepEqual(await run(args, input, {}, { fs }), {
      exitCode: 0, stdout: Buffer.from("4142\nAB\n4344\nCD\n").toString("hex"), stderr: "",
    });
    assert.deepEqual(await readFuseFile(fs, "/layout"), contents);
  });
}

test("format files and inline formats preserve argument order and the final address", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/hex", Buffer.from(hex + "\n"));
  await writeFuseFile(fs, "/end", Buffer.from('"end=%_Ax\\n"\n'));
  assert.deepEqual(await run(["-f", "hex", "-e", chars, "-f", "end"], input, {}, { fs }), {
    exitCode: 0, stdout: Buffer.from("4142\nAB\n4344\nCD\nend=4\n").toString("hex"), stderr: "",
  });
});

test("empty or comment-only format files preserve the default layout", async () => {
  const fs = createMemoryFuseFileSystem();
  for (const content of ["", "\n \t\n # ignored\n# final comment"]) {
    await writeFuseFile(fs, "/layout", Buffer.from(content));
    assert.deepEqual(await run(["-f", "layout"], input, {}, { fs }), await run([], input));
  }
});

test("format-file comments do not consume formats and a quoted hash stays literal", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/layout", Buffer.from('# ignored\n1/1 "#%02x\\n"\n'));
  assert.deepEqual(await run(["-f", "layout"], Buffer.from("A"), { limits: { maxFormats: 1 } }, { fs }), {
    exitCode: 0, stdout: Buffer.from("#41\n").toString("hex"), stderr: "",
  });
});

for (const [path, contents, diagnostic] of [
  ["missing", undefined, "missing: No such file or directory"],
  ["/", undefined, "/: Is a directory"],
  ["layout", "invalid\n", "bad format: invalid"],
] as const) {
  test(`invalid format file ${path} fails before reading input`, async () => {
    const fs = createMemoryFuseFileSystem();
    if (contents !== undefined) await writeFuseFile(fs, "/layout", Buffer.from(contents));
    const result = await run(["-f", path], input, {}, {
      fs, stdin: { [Symbol.asyncIterator]() { assert.fail("input must not be read"); } },
    });
    assert.deepEqual(result, { exitCode: 1, stdout: "", stderr: Buffer.from(`hexdump: ${diagnostic}\n`).toString("hex") });
  });
}

for (const args of [["-f"], ["--format-file"]]) test(`${args[0]} requires a filename`, async () => {
  assert.deepEqual(await run(args), {
    exitCode: 1, stdout: "", stderr: Buffer.from("hexdump: -f requires a format file\n").toString("hex"),
  });
});

for (const [limits, contents, diagnostic] of [
  [{ maxFormats: 1 }, `${hex}\n${chars}\n`, "format count"],
  [{ maxInputBytes: 4 }, "# comment\n", "input bytes"],
  [{ maxBufferedBytes: 4096 }, '"' + "a".repeat(2048) + '"\n', "buffered bytes"],
  [{ maxWork: 200 }, "#" + "a".repeat(256), "work"],
] as const) test(`format files respect ${diagnostic} limits`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/layout", Buffer.from(contents));
  const result = await run(["-f", "layout"], input, { limits }, { fs });
  assert.deepEqual(result, {
    exitCode: 1, stdout: "", stderr: Buffer.from(`hexdump: ${diagnostic} limit exceeded\n`).toString("hex"),
  });
});

test("hd adds file formats after its canonical layout", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/layout", Buffer.from(hex));
  assert.deepEqual(await run(["-f", "layout"], input, {}, { fs }, "hd"), await run(["-e", hex], input, {}, {}, "hd"));
});

for (const mode of ["success", "invalid", "cancelled"] as const) test(`format-file handles are released after ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const caller = new AbortController();
  await writeFuseFile(fs, "/layout", Buffer.from(mode === "invalid" ? "invalid" : hex));
  let releases = 0;
  const release = fs.release.bind(fs);
  fs.release = async (...args) => { releases++; await release(...args); };
  const read = fs.read.bind(fs);
  fs.read = async (...args) => {
    const bytes = await read(...args);
    if (mode === "cancelled") caller.abort(false);
    return bytes;
  };
  const execution = run(["-f", "layout"], input, {}, { fs, signal: caller.signal });
  if (mode === "cancelled") await assert.rejects(execution, error => error === false);
  else assert.equal((await execution).exitCode, mode === "success" ? 0 : 1);
  assert.equal(releases, 1);
});

test("format lines survive short reads without applying data skip and length", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/layout", Buffer.from(`# ignored\n${hex}\r\n${chars}`));
  const read = fs.read.bind(fs);
  fs.read = (ino, fh, offset, size, controls) => read(ino, fh, offset, Math.min(size, 3), controls);
  await writeFuseFile(fs, "/input", input);
  assert.deepEqual(await run(["-s1", "-n2", "-f", "layout", "/input"], undefined, {}, { fs }), {
    exitCode: 0, stdout: Buffer.from("4243\nBC\n").toString("hex"), stderr: "",
  });
});
