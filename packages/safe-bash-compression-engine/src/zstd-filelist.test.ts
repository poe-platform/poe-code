import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { planOperands } from "./files.js";
import { parseOptions } from "./options.js";

for (const chunkSize of [1, 7, 65536]) {
  test(`file lists preserve UTF-8, BOM, CRLF and operand order in ${chunkSize}-byte reads`, async () => {
    const fs = createMemoryFuseFileSystem();
    const names = ["explicit", "\uFEFFrésumé文😀", "with space", "last"];
    for (const name of names) await writeFuseFile(fs, `/${name}`, new Uint8Array([1]));
    await writeFuseFile(fs, "/list", new TextEncoder().encode(`${names[1]}\r\n\nwith space\r\n`));
    await writeFuseFile(fs, "/second", new TextEncoder().encode("last"));
    const read = fs.read.bind(fs);
    fs.read = (ino, handle, offset, length, options) => read(ino, handle, offset, Math.min(length, chunkSize), options);
    const context: CommandContext = { command: "zstd", args: [], cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write() {} }, stderr: { async write() {} } };
    const plans = await planOperands(context, parseOptions("zstd", ["-c", "explicit", "--filelist=list", "--filelist=second"]));
    try { assert.deepEqual(plans.map(plan => plan.source), names.map(name => `/${name}`)); }
    finally { await Promise.all(plans.map(plan => plan.release())); await fs.destroy(); }
  });
}

for (const [name, bytes, error] of [
  ["NUL in a long line", new TextEncoder().encode("a".repeat(4 * 1024 * 1024) + "\0\n"), /null byte/],
  ["incomplete UTF-8 at EOF", new Uint8Array([0x61, 0xe2, 0x82]), /encoded|encoding|UTF/i],
  ["invalid UTF-8 after NUL", new Uint8Array([0, 0xff, 10]), /encoded|encoding|UTF/i],
] as const) {
  test(`file lists reject ${name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/list", bytes);
    const context: CommandContext = { command: "zstd", args: [], cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write() {} }, stderr: { async write() {} } };
    try { await assert.rejects(planOperands(context, parseOptions("zstd", ["-c", "--filelist=list"])), error); }
    finally { await fs.destroy(); }
  });
}

test("sparse file lists skip long blank spans and preserve the final operand", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/active", new Uint8Array([1]));
  await writeFuseFile(fs, "/list", new TextEncoder().encode("\n".repeat(1024 * 1024) + "skipped.zst\n" + "\r\n".repeat(32768) + "active"));
  const context: CommandContext = { command: "zstd", args: [], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write() {} }, stderr: { async write() {} } };
  const plans = await planOperands(context, parseOptions("zstd", ["-c", "--exclude-compressed", "--filelist=list"]));
  try { assert.deepEqual(plans.map(plan => plan.source), ["/active"]); }
  finally { await Promise.all(plans.map(plan => plan.release())); await fs.destroy(); }
});
