import { mkdirFusePath, setattrFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../../src/shell/shell.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { prCommands } from "../../../src/commands/pr/index.js";
import { extraCases } from "./extra-fixtures.js";

for (const [args, date, title] of [
  ["--date-format=AUDITDATE a", "AUDITDATE", "a"],
  ["--date-format AUDITDATE a", "AUDITDATE", "a"],
  ["--date-format='%Y/%m/%d %H:%M %%' a", "2000/01/01 00:00 %", "a"],
  ["--date-format='' a", "", "a"],
  ["--date-format='%F'", "2001-01-01", ""],
  ["-m --date-format='%F' a b", "2001-01-01", ""],
] as const) test(`custom header date: ${args}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  for (const name of ["a", "b"]) {
    await writeFuseFile(fs, `/work/${name}`, Buffer.from("alpha\nbeta\n"));
    await setattrFusePath(fs, `/work/${name}`, {atimeNs:BigInt(946684800000)*1000000n,mtimeNs:BigInt(946684800000)*1000000n});
  }
  const shell = new Shell({ fs: fs, cwd: "/work", env: { LC_ALL: "C", TZ: "UTC", POSIXLY_CORRECT: "1" } })
    .use(prCommands({ clock: () => 978307200000 }));
  try {
    const result = await shell.exec(`pr ${args}`, { stdin: Buffer.from("alpha\nbeta\n") });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    const padding = Math.max(0, 72 - date.length - title.length - "Page 1".length);
    assert.equal(result.stdout.split("\n")[2], `${date}${" ".repeat(Math.floor(padding / 2))}${title}${" ".repeat(Math.ceil(padding / 2))}Page 1`);
  } finally { await shell.dispose(); }
});

test("custom header date requires an argument", async () => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(prCommands());
  try {
    const result = await shell.exec("pr --date-format");
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "pr: option '--date-format' requires an argument\nTry 'pr --help' for more information.\n");
  } finally { await shell.dispose(); }
});

for (const [args, stdout] of [
  ["-T -W 30 -2 data", "a\tb      c       d\n"],
  ["-T -W 30 -2 -a data", "a\tb      c       d\n"],
  ["-T -s: -2 data", "a\tb:c\t  d\n"],
  ["-m -T left data", "LEFT\t\t\t\t    a\t    b\nRIGHT\t\t\t\t    c\t    d\n"],
  ["-T data", "a\tb\nc\td\n"],
  ["-T -e8 data", "a       b\nc       d\n"],
  ["-T -W 30 -2 -e8 data", "a\tb      c       d\n"],
] as const) test(`input tabs at column-relative stops: ${args}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/data", Buffer.from("a\tb\nc\td\n"));
  await writeFuseFile(fs, "/work/left", Buffer.from("LEFT\nRIGHT\n"));
  const shell = new Shell({ fs: fs, cwd: "/work", env: { LC_ALL: "C", TZ: "UTC" } }).use(prCommands());
  try {
    const result = await shell.exec(`pr ${args}`);
    assert.deepEqual({ stdout: result.stdout, stderr: result.stderr, status: result.exitCode }, {
      stdout, stderr: "", status: 0,
    });
  } finally { await shell.dispose(); }
});

for (const fixture of extraCases) test(`extra native: ${fixture.name}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work/directory", { recursive: true });
  for (const [name, text] of Object.entries({ a: "a\nb\nc\nd\n", b: "B\n", empty: "" })) {
    await writeFuseFile(fs, `/work/${name}`, Buffer.from(text));
    await setattrFusePath(fs, `/work/${name}`, {atimeNs:BigInt(946684800000)*1000000n,mtimeNs:BigInt(946684800000)*1000000n});
  }
  const shell = new Shell({ fs: fs, cwd: "/work", env: { LC_ALL: "C", TZ: "UTC" } }).use(prCommands({ clock: () => 946684800000 }));
  try {
    const result = await shell.exec(`pr ${fixture.args.map(value => `'${value.split("'").join("'\\''")}'`).join(" ")}`, { stdin: Buffer.from(fixture.inputHex, "hex") });
    assert.deepEqual({ stdoutHex: Buffer.from(result.stdoutBytes).toString("hex"), stderrHex: Buffer.from(result.stderrBytes).toString("hex"), status: result.exitCode }, {
      stdoutHex: fixture.stdoutHex, stderrHex: fixture.stderrHex, status: fixture.status,
    });
  } finally { await shell.dispose(); }
});
