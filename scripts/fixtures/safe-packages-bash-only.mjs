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
import { soxCommands } from "@poe-platform/safe-bash/commands/sox";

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
await assert.rejects(import("@poe-platform/safe-bash/commands/sqlite3"), error =>
  ["ERR_PACKAGE_PATH_NOT_EXPORTED", "ERR_MODULE_NOT_FOUND"].includes(error.code));
const registry = new defaultEntry.CommandRegistry();
defaultEntry.agentCommands().setup({ commands: registry });
assert.deepEqual(registry.list().map(command => command.name).sort(), names);
assert.deepEqual(nodeEntry.createAgentCommands().map(command => command.name).sort(), names);

const fs = createMemoryFuseFileSystem();
const shell = new nodeEntry.Shell({ fs }).use(defaultEntry.agentCommands())
  .use(pythonCommands()).use(rubyCommands()).use(tesseractCommands()).use(ocrmypdfCommands()).use(soxCommands());
try {
  const removed = await shell.exec('sqlite3 :memory: "SELECT 1"');
  assert.equal(removed.exitCode, 127);
  assert.equal(removed.stdout, "");
  await writeFuseFile(fs, "/message", new TextEncoder().encode("installed\n"));
  await writeFuseFile(fs, "/blank.pgm", new TextEncoder().encode("P2\n32 32\n255\n" + "255 ".repeat(1024)));
  // Start the installed WASM runtimes and native OCR engine with its bundled model.
  for (const [script, stdout] of [
    ["cat /message | wc -c", "10\n"],
    ["LC_ALL=C TZ=AAA0BBB,J1/0,J365/25 date --date @1718452800 '+%F %T|%z|%Z'", "2024-06-15 13:00:00|+0100|BBB\n"],
    ["LC_ALL=C TZ=AAA0BBB-0:30,J1/0,J365/24:30 date --date @1735687800 '+%F %T|%z|%Z'", "2025-01-01 00:00:00|+0030|BBB\n"],
    ["python3 -c 'import json; print(json.dumps(42))'", "42\n"],
    ["ruby -e 'puts 42'", "42\n"],
    ["ffmpeg -v error -f lavfi -i sine=d=0.01:r=8000 -f wav pipe:1 | ffprobe -show_entries stream=codec_name -of csv=p=0 pipe:0", "pcm_s16le\n"],
    ["magick -size 12x8 xc:red /page.pdf; magick -density 144 /page.pdf /page.png; identify -format '%wx%h' /page.png", "24x16"],
    ["jq -nr '[1,2,3] | add'", "6\n"],
    ["sox -r 8000 -n /tone.wav synth 0.01 sine 440; soxi -r /tone.wav", "8000\n"],
    ["qpdf /page.pdf /copy.pdf; qpdf --show-npages /copy.pdf", "1\n"],
    ["pdfinfo /copy.pdf | awk '/^Pages:/ {print $2}'", "1\n"],
    ["pdftocairo -png -singlefile -scale-to 32 /copy.pdf /render; identify -format '%wx%h' /render.png", "32x22"],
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
