import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../../src/shell/shell.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { csplitCommands } from "../../../src/commands/csplit/index.js";
import { extendedCases } from "./extended-fixtures.js";

for (const fixture of extendedCases) test(`GNU 8.30 exact capture: ${fixture.name}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/input", new TextEncoder().encode(fixture.input));
  const shell = new Shell({ fs: fs, cwd: "/work", env: { LC_ALL: "C" } }).use(csplitCommands());
  try {
    const args = fixture.args.map(value => `'${value.split("'").join("'\\''")}'`).join(" ");
    const result = await shell.exec(`csplit ${args} < input`);
    assert.deepEqual({ stdout: result.stdout, stderr: result.stderr, status: result.exitCode }, {
      stdout: fixture.stdout, stderr: fixture.stderr ?? "", status: fixture.status ?? 0,
    });
    const files: Record<string, string> = {};
    for (const entry of await readFuseDirectory(fs, "/work")) if (Buffer.from(entry.name).toString() !== "input") files[Buffer.from(entry.name).toString()] = new TextDecoder().decode(await readFuseFile(fs, `/work/${Buffer.from(entry.name).toString()}`));
    assert.deepEqual(files, fixture.files);
  } finally { await shell.dispose(); }
});
