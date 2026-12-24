import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { RustWasmBash } from "./index.js";

for (const command of ["zless", "zmore"]) test(`${command} runs natively with compressed files, stdin and binary output`, async () => {
  const fs = createMemoryFuseFileSystem();
  const bytes = Buffer.from([0, 255, 128, 10, 65]);
  const compressed = gzipSync(bytes);
  await writeFuseFile(fs, "/data.gz", compressed);
  const shell = new RustWasmBash({ fs, cwd: "/", forceNative: true });
  try {
    for (const script of [`${command} data.gz`, `${command} < data.gz`, `${command} - - < data.gz`]) {
      const result = await shell.exec(script);
      assert.equal(result.exitCode, 0, result.stderr);
      const expected = command === "zmore" && script.includes("- -")
        ? Buffer.concat([Buffer.from("::::::::::::::\n-\n::::::::::::::\n"), bytes, Buffer.from("::::::::::::::\n-\n::::::::::::::\n")]) : bytes;
      assert.deepEqual(Buffer.from(result.stdoutBytes), expected);
      assert.equal(result.stderr, "");
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/data.gz")), compressed);
    if (command === "zless") {
      const numbered = await shell.exec("zless -N data.gz");
      assert.deepEqual(Buffer.from(numbered.stdoutBytes), Buffer.concat([
        Buffer.from("     1  "), bytes.subarray(0, 4), Buffer.from("     2  "), bytes.subarray(4),
      ]));
    }
    assert.equal(shell._companion, null);
  } finally { await shell.dispose(); }
});

test("compressed pager options and corrupt trailers retain pager status", async () => {
  const fs = createMemoryFuseFileSystem();
  const bad = gzipSync("alpha\nbeta\n");
  bad[bad.length - 8] ^= 1;
  await writeFuseFile(fs, "/bad.gz", bad);
  await writeFuseFile(fs, "/good.gz", gzipSync("later\n"));
  const shell = new RustWasmBash({ fs, cwd: "/", forceNative: true });
  try {
    const less = await shell.exec("zless -N bad.gz good.gz");
    assert.deepEqual([less.exitCode, less.stdout, less.stderr], [0,
      "     1  alpha\n     2  beta\n     1  later\n", "gzip: bad.gz: incorrect data check (CRC)\n"]);
    const more = await shell.exec("zmore bad.gz good.gz");
    assert.deepEqual([more.exitCode, more.stdout, more.stderr], [0,
      "::::::::::::::\nbad.gz\n::::::::::::::\nalpha\nbeta\n\ngzip: bad.gz: invalid compressed data--crc error\n::::::::::::::\ngood.gz\n::::::::::::::\nlater\n", ""]);
    const invalid = await shell.exec("zmore -N bad.gz");
    assert.deepEqual([invalid.exitCode, invalid.stdout, invalid.stderr], [1, "", "zmore: -N: unknown option; try 'zmore --help' for help\n"]);
    assert.equal((await shell.exec("command -v zless zmore")).exitCode, 0);
  } finally { await shell.dispose(); }
});

for (const command of ["zless", "zmore"]) test(`${command} preserves input limits and cancellation`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/data.gz", gzipSync("alpha\nbeta\n"));
  const shell = new RustWasmBash({ fs, cwd: "/", forceNative: true });
  try {
    await assert.rejects(shell.exec(`${command} data.gz`, { limits: { maxInputBytes: 2 } }), { limit: "maxInputBytes" });
    const length = gzipSync("alpha\nbeta\n").length;
    await assert.rejects(shell.exec(`${command} data.gz data.gz`, { limits: { maxInputBytes: length } }), { limit: "maxInputBytes" });
    await assert.rejects(shell.exec(`${command} data.gz`, { limits: { maxOutputBytes: 2 } }), { limit: "maxOutputBytes" });
    await writeFuseFile(fs, "/large.gz", gzipSync(Buffer.alloc(256 * 1024, 65)));
    await assert.rejects(shell.exec(`${command} large.gz`, { limits: { maxMemoryBytes: 128 * 1024 } }), { limit: "maxMemoryBytes" });
    const controller = new AbortController();
    const reason = new Error("stop paging");
    let closed = false;
    const stdin = (async function* () {
      try { yield Buffer.from("plain\n"); controller.abort(reason); yield Buffer.from("late\n"); }
      finally { closed = true; }
    })();
    await assert.rejects(shell.exec(command, { stdin, signal: controller.signal }), error => error === reason);
    assert.equal(closed, true);
  } finally { await shell.dispose(); }
});

test("compressed pagers retain output before truncated trailers and continue to later files", async () => {
  const fs = createMemoryFuseFileSystem();
  const compressed = gzipSync("prefix\n");
  await writeFuseFile(fs, "/short.gz", compressed.subarray(0, -4));
  await writeFuseFile(fs, "/tail.gz", gzipSync("later\n"));
  const shell = new RustWasmBash({ fs, cwd: "/", forceNative: true });
  try {
    const less = await shell.exec("zless short.gz tail.gz");
    assert.deepEqual([less.exitCode, less.stdout, less.stderr], [0, "prefix\nlater\n", "gzip: short.gz: unexpected end of file\n"]);
    const more = await shell.exec("zmore short.gz");
    assert.deepEqual([more.exitCode, more.stdout, more.stderr], [0, "prefix\n\ngzip: short.gz: unexpected end of file\n", ""]);
  } finally { await shell.dispose(); }
});

test("compressed pagers accept plain input, concatenated members and literal operands", async () => {
  const fs = createMemoryFuseFileSystem();
  const members = Buffer.concat([gzipSync("alpha\n"), gzipSync("beta\n")]);
  for (const [name, bytes] of [["/members.gz", members], ["/plain", Buffer.from("plain\n")], ["/-N", gzipSync("literal\n")]]) {
    await writeFuseFile(fs, name, bytes);
  }
  const shell = new RustWasmBash({ fs, cwd: "/", forceNative: true });
  try {
    for (const [script, stdout] of [
      ["zless members.gz", "alpha\nbeta\n"], ["zmore members", "alpha\nbeta\n"],
      ["zless +2 members.gz", "beta\n"], ["zless -p beta members.gz", "beta\n"],
      ["zless plain", "plain\n"], ["zmore plain", "plain\n"],
      ["zless -- -N", "literal\n"], ["zmore -- -N", "literal\n"],
      ["zmore missing", "gzip: missing: No such file or directory\n"],
      ["zless --version missing", "zless (safe-bash virtual implementation)\n"],
      ["zmore --verbose missing", "zmore (safe-bash virtual implementation)\n"],
    ]) {
      const result = await shell.exec(script);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ""], script);
    }
    const missing = await shell.exec("zless missing");
    assert.equal(missing.exitCode, 1);
    assert.match(missing.stderr, /less: missing:.*ENOENT/);
  } finally { await shell.dispose(); }
});
