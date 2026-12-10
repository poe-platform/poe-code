import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { Shell, createMemoryFuseFileSystem, iconvCommands } from "../../../src/index.js";
import { run } from "./helpers.js";

const input = new TextEncoder().encode("Changed café\n");
const expected = Uint8Array.from(Buffer.from("004300680061006e006700650064002000630061006600e9000a", "hex"));

test("iconv preserves retained sink chunks across repeated scratch-buffer flushes", async () => {
  const text = Array.from({ length: 4000 }, (_, i) => `record-${i} café\n`).join("");
  const chunks: Uint8Array[] = [];
  const result = await run(["-f", "ISO-8859-1", "-t", "UTF-8"], Buffer.from(text, "latin1"), {}, {
    stdout: { async write(chunk) { chunks.push(chunk); } },
  });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderrHex, "");
  assert.ok(chunks.length > 1);
  assert.ok(Buffer.concat(chunks).equals(Buffer.from(text, "utf8")), "retained iconv output must match every converted byte");
});

for (const option of ["-o result", "-oresult", "--output=result", "--output result"]) {
  for (const operand of ["source", "", "-"]) test(`iconv ${option} converts ${operand || "stdin"} to a VFS file`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/work");
    await writeFuseFile(fs, "/work/source", input);
    await writeFuseFile(fs, "/work/result", new TextEncoder().encode("old longer content must be truncated"));
    const shell = new Shell({ fs: fs, cwd: "/work" }).use(iconvCommands());
    try {
      const result = await shell.exec(`iconv -f UTF-8 -t UTF-16BE ${option} ${operand}`, { stdin: input });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdoutBytes.length, 0);
      assert.equal(result.stderr, "");
      assert.deepEqual(await readFuseFile(fs, "/work/result"), expected);
      assert.deepEqual(await readFuseFile(fs, "/work/source"), input);
    } finally { await shell.dispose(); }
  });
}

test("iconv output '-' uses stdout and repeated options select the last destination", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs: fs }).use(iconvCommands());
  try {
    const result = await shell.exec("iconv -f UTF-8 -t UTF-16BE -o unused --output=-", { stdin: input });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.stdoutBytes, expected);
    assert.deepEqual(await readFuseDirectory(fs, "/"), []);
  } finally { await shell.dispose(); }
});

test("iconv concatenates converted inputs into one output file", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/source", input);
  const shell = new Shell({ fs: fs }).use(iconvCommands());
  try {
    const result = await shell.exec("iconv -f UTF-8 -t UTF-16BE -o result source source");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(await readFuseFile(fs, "/result"), Uint8Array.from([...expected, ...expected]));
  } finally { await shell.dispose(); }
});

for (const option of ["-o", "--output"]) test(`iconv ${option} requires a destination`, async () => {
  const result = await run(["-f", "UTF-8", "-t", "UTF-16BE", option], input);
  assert.equal(result.exitCode, 64);
  assert.match(Buffer.from(result.stderrHex, "hex").toString(), /requires an argument/);
  assert.equal(result.stdoutHex, "");
});

test("iconv reports output filesystem errors without emitting converted stdout", async () => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(iconvCommands());
  try {
    const result = await shell.exec("iconv -f UTF-8 -t UTF-16BE --output=missing/result", { stdin: input });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /iconv:.*output.*No such file or directory/);
    assert.equal(result.stdoutBytes.length, 0);
  } finally { await shell.dispose(); }
});

test("iconv file output enforces the conversion output budget", async () => {
  const fs = createMemoryFuseFileSystem();
  const result = await run(["-f", "UTF-8", "-t", "UTF-16BE", "-o", "result"], input,
    { limits: { maxOutputBytes: expected.length - 1 } }, { fs: fs });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdoutHex, "");
  assert.match(Buffer.from(result.stderrHex, "hex").toString(), /output bytes limit exceeded/);
  assert.deepEqual(await readFuseFile(fs, "/result"), new Uint8Array());
});

test("iconv cancellation drains its admitted filesystem writer", async () => {
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController();
  const reason = new Error("stop conversion");
  let retired = false;
  fs.write = async (_ino, _fh, _offset, bytes) => {
    assert.deepEqual(bytes, expected);
    controller.abort(reason);
    return bytes.length;
  };
  const release = fs.release.bind(fs);
  fs.release = async (...args) => { try { await release(...args); } finally { retired = true; } };
  await assert.rejects(run(["-f", "UTF-8", "-t", "UTF-16BE", "-o", "result"], input, {},
    { fs: fs, signal: controller.signal }), error => error === reason);
  assert.equal(retired, true);
});
