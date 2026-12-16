import assert from "node:assert/strict";
import * as defaultEntry from "@poe-platform/safe-bash";
import * as nodeEntry from "@poe-platform/safe-bash/node";
import { FsError, createMemoryFuseFileSystem, posixPath, writeFuseFile } from "@poe-platform/safe-fs/core";
import { posixPath as contractPath } from "@poe-platform/safe-bash/contracts";
import { posixPath as indexedPath } from "@poe-platform/safe-bash/contracts/index";
import { posixPath as directPath } from "@poe-platform/safe-bash/contracts/path";
import { createCommandArguments } from "@poe-platform/safe-bash/contracts/command";
import { pythonCommands } from "@poe-platform/safe-bash/commands/python";
import { rubyCommands } from "@poe-platform/safe-bash/commands/ruby";
import { tesseractCommands } from "@poe-platform/safe-bash/commands/tesseract";
import { ocrmypdfCommands } from "@poe-platform/safe-bash/commands/ocrmypdf";

for (const entry of [defaultEntry, nodeEntry]) {
  for (const name of ["createSqlite3Command", "createSqlite3Commands", "sqlite3Commands"]) {
    assert.equal(Object.hasOwn(entry, name), false, name);
  }
  assert.equal(entry.FsError, FsError);
  assert.equal(entry.createMemoryFuseFileSystem, createMemoryFuseFileSystem);
  assert.equal(entry.posixPath, posixPath);
  assert.equal(entry.createCommandArguments, createCommandArguments);
}
for (const paths of [contractPath, indexedPath, directPath]) assert.equal(paths, posixPath);
assert.equal(Object.getPrototypeOf(nodeEntry.Shell.prototype), defaultEntry.Shell.prototype);

const names = defaultEntry.createAgentCommands().map(command => command.name).sort();
assert.equal(names.includes("sqlite3"), false);
await assert.rejects(import("@poe-platform/safe-bash/commands/sqlite3"), { code: "ERR_PACKAGE_PATH_NOT_EXPORTED" });
const registry = new defaultEntry.CommandRegistry();
defaultEntry.agentCommands().setup({ commands: registry });
assert.deepEqual(registry.list().map(command => command.name).sort(), names);
assert.deepEqual(nodeEntry.createAgentCommands().map(command => command.name).sort(), names);

const fs = createMemoryFuseFileSystem();
const shell = new nodeEntry.Shell({ fs }).use(defaultEntry.agentCommands())
  .use(pythonCommands()).use(rubyCommands()).use(tesseractCommands()).use(ocrmypdfCommands());
try {
  const removed = await shell.exec('sqlite3 :memory: "SELECT 1"');
  assert.equal(removed.exitCode, 127);
  assert.equal(removed.stdout, "");
  await writeFuseFile(fs, "/message", new TextEncoder().encode("installed\n"));
  await writeFuseFile(fs, "/blank.pgm", new TextEncoder().encode("P2\n32 32\n255\n" + "255 ".repeat(1024)));
  // Start the installed WASM runtimes and native OCR engine with its bundled model.
  for (const [script, stdout] of [
    ["cat /message | wc -c", "10\n"],
    ["python3 -c 'import json; print(json.dumps(42))'", "42\n"],
    ["ruby -e 'puts 42'", "42\n"],
    ["tesseract /blank.pgm stdout --psm 6", ""],
  ]) {
    const result = await shell.exec(script);
    assert.equal(result.exitCode, 0, `${script}: ${result.stderr}`);
    assert.equal(result.stdout, stdout, script);
    assert.equal(result.stderr, "", script);
  }
  const pdf = await shell.exec("ocrmypdf --version");
  assert.equal(pdf.exitCode, 0, pdf.stderr);
  assert.match(pdf.stdout, /^\d+\.\d+\.\d+\+poe\n$/);
  assert.equal(pdf.stderr, "");
} finally {
  await shell.dispose();
  await fs.destroy();
}
console.log("Standalone Safe Bash: public entries, registration, shared filesystem, pipeline, WASM and native OCR startup passed");
