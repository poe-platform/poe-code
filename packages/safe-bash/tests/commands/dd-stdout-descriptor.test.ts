import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { readFuseFile, renameFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { printfCommands } from "../../src/commands/printf/index.js";
import { ddCommands } from "../../src/commands/dd/index.js";

const bytes = (text: string) => new TextEncoder().encode(text);

for (const [input, script, expected] of [
  ["XY\0\0", "dd if=/input bs=2 conv=sparse,notrunc status=none 1<>/output", "XYcdefgh"],
  ["XY\0\0", "dd if=/input bs=2 conv=sparse status=none 3<>/output >&3", "XYcdefgh"],
  ["\0\0XY", "dd if=/input bs=2 seek=1 conv=sparse status=none 1<>/output", "abcdXYgh"],
  ["XY\0", "{ read -N 2 prefix <&3; dd if=/input bs=2 conv=sparse status=none >&3; printf Z >&3; } 3<>/output", "abXYeZgh"],
  ["\0".repeat(12), "dd if=/input bs=2 conv=sparse status=none 1<>/output", "abcdefgh\0\0\0\0"],
  ["\0\0", "{ dd if=/input bs=2 seek=5 conv=sparse status=none >&3; printf Z >&3; } 3<>/output", "abcdefgh\0\0\0\0Z"],
  ["XY\0\0", "dd if=/input bs=2 conv=sparse status=none >/output", "XY\0\0"],
  ["XY\0\0", "{ dd if=/input bs=2 conv=sparse status=none; printf Z; } >>/output", "abcdefghXY\0\0Z"],
  ["\0\0XY", "dd if=/input bs=2 conv=sparse status=none >>/output", "abcdefghXY"],
  ["\0".repeat(12), "dd if=/input bs=2 conv=sparse status=none >>/output", "abcdefgh\0\0\0\0"],
  ["XY\0\0", "dd if=/input bs=2 conv=notrunc status=none 1<>/output", "XY\0\0efgh"],
  ["XY\0\0", "dd if=/input of=/output bs=2 conv=sparse,notrunc status=none", "XYcdefgh"],
] as const) test(`bundled dd sparse stdout preserves bytes and cursor: ${JSON.stringify(input)} ${script}`, async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(ddCommands()).use(printfCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, "/input", bytes(input));
  await writeFuseFile(fs, "/output", bytes("abcdefgh"));
  const result = await shell.exec(script);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.deepEqual(await readFuseFile(fs, "/output"), bytes(expected));
});

for (const [script, expected] of [
  ["dd if=/input bs=1 seek=2 conv=notrunc status=none 1<>/output", "abXYefgh"],
  ["{ read -N 2 prefix <&3; dd if=/input bs=1 seek=2 conv=notrunc status=none >&3; printf Z >&3; } 3<>/output", "abcdXYZh"],
  ["{ printf ab; dd if=/input bs=1 seek=2 status=none; printf Z; } >/output", "ab\0\0XYZ"],
  ["dd if=/input bs=1 seek=2 status=none >>/output", "abcdefghXY"],
  ["dd if=/input bs=1 seek=100 count=0 status=none 1<>/output", "abcdefgh"],
  ["dd if=/input bs=2 count=1 conv=notrunc oflag=append status=none 1<>/output", "abcdefghXY"],
  ["{ printf P >&3; dd if=/input bs=2 seek=1 conv=notrunc oflag=append status=none >&3; printf Z >&3; } 3<>/output", "PbcdefghXYZ"],
  ["{ dd if=/input count=0 oflag=append status=none >&3; printf Z >&3; } 3<>/output", "abcdefghZ"],
  ["{ dd if=/input count=0 seek=1 oflag=append status=none >&3; printf Z >&3; } 3<>/output", "abcdefghZ"],
  ["{ dd if=/input bs=2 oflag=append status=none >&3; printf Z >&3; } 3>>/output", "abcdefghXYZ"],
  ["{ printf ab; dd if=/input bs=2 seek=1 oflag=append status=none; printf Z; } >/output", "abXYZ"],
] as const) test(`bundled dd retains stdout descriptor: ${script}`, async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, limits: { maxOutputBytes: 5 } }).use(ddCommands()).use(printfCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, "/input", bytes("XY"));
  await writeFuseFile(fs, "/output", bytes("abcdefgh"));
  const result = await shell.exec(script);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.deepEqual(await readFuseFile(fs, "/output"), bytes(expected));
});

for (const conversion of ["fsync", "fdatasync"]) test(`bundled dd synchronizes the borrowed output for ${conversion}`, async t => {
  const fs = createMemoryFuseFileSystem();
  const fsync = fs.fsync!;
  const calls: boolean[] = [];
  fs.fsync = async (ino, fh, dataOnly, options) => {
    calls.push(dataOnly);
    await fsync(ino, fh, dataOnly, options);
  };
  const shell = new Shell({ fs, limits: { maxOutputBytes: 5 } }).use(ddCommands()).use(printfCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, "/input", bytes("X"));
  const result = await shell.exec(`{ dd if=/input bs=1 conv=${conversion} status=none; printf Y; } >/output`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.deepEqual(calls, [conversion === "fdatasync"]);
  assert.deepEqual(await readFuseFile(fs, "/output"), bytes("XY"));
});

// Replacing the pathname must not replace the descriptor borrowed by dd.
for (const append of [false, true]) test(`stdout seek, sync and append=${append} retain the opened inode after pathname replacement`, async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(ddCommands()).use(printfCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, "/input", bytes("XY"));
  await writeFuseFile(fs, "/output", bytes("abcdefgh"));
  shell.register({ name: "replace", async execute() {
    await renameFusePath(fs, "/output", "/retained");
    await writeFuseFile(fs, "/output", bytes("replacement"));
    return { exitCode: 0 };
  } });
  const result = await shell.exec(`{ replace; dd if=/input bs=1 seek=2 conv=notrunc,fsync ${append ? "oflag=append" : ""} status=none; printf Z; } 1<>/output`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.deepEqual(await readFuseFile(fs, "/retained"), bytes(append ? "abcdefghXYZ" : "abXYZfgh"));
  assert.deepEqual(await readFuseFile(fs, "/output"), bytes("replacement"));
});

test("sparse stdout metadata and extension retain the opened inode after pathname replacement", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(ddCommands()).use(printfCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, "/input", bytes("\0".repeat(12)));
  await writeFuseFile(fs, "/output", bytes("abcdefgh"));
  shell.register({ name: "replace", async execute() {
    await renameFusePath(fs, "/output", "/retained");
    await writeFuseFile(fs, "/output", bytes("replacement"));
    return { exitCode: 0 };
  } });
  const result = await shell.exec("{ replace; dd if=/input bs=2 conv=sparse status=none >&3; printf Z >&3; } 3<>/output");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.deepEqual(await readFuseFile(fs, "/retained"), bytes("abcdefgh\0\0\0\0Z"));
  assert.deepEqual(await readFuseFile(fs, "/output"), bytes("replacement"));
});
