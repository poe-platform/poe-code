import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import test from "node:test";
import { createMemoryFuseFileSystem, createOverlayFuseFileSystem } from "@poe-code/safe-fs";
import { CommandRegistry } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/shell.js";
import { createApplyPatchCommands } from "safe-bash-command-apply-patch";
import { createSplitCommands } from "safe-bash-command-split";
import { createCsplitCommands } from "safe-bash-command-csplit";
import { createDos2unixCommands } from "safe-bash-command-dos2unix";
import { createXanCommands } from "safe-bash-command-xan";
import { docxCommands } from "../../src/commands/docx/index.js";
import { pptxCommands } from "../../src/commands/pptx/index.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const patchInput = "*** Begin Patch\n*** Update File: /patch.txt\n@@\n-old\n+new\n*** Add File: /added.txt\n+added\n*** End Patch\n";

test("apply_patch updates retained-staging memory files without global Buffer", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/patch.txt", encoder.encode("old\n"));
  const shell = new Shell({ fs: fs, cwd: "/", commands: new CommandRegistry(createApplyPatchCommands()) });
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "Buffer")!;
  try {
    Reflect.deleteProperty(globalThis, "Buffer");
    const result = await shell.exec("apply_patch", { stdin: patchInput });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(decoder.decode(await readFuseFile(fs, "/patch.txt")), "new\n");
    assert.equal(decoder.decode(await readFuseFile(fs, "/added.txt")), "added\n");
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => Buffer.from(entry.name).toString("utf8")).sort(), ["added.txt", "patch.txt"]);
    assert.equal(globalThis.Buffer, undefined);
  } finally {
    Object.defineProperty(globalThis, "Buffer", descriptor);
    await shell.dispose();
  }
});

for (const keepDate of [false, true]) test(`file commands preserve lower files on an overlay without global Buffer (keepDate=${keepDate})`, async () => {
  const lower = createMemoryFuseFileSystem();
  const originals = { "/patch.txt": "old\n", "/lines.txt": "one\n---\ntwo\n", "/dos.txt": "one\r\ntwo\r\n", "/unix.txt": "one\ntwo\n" };
  for (const [path, text] of Object.entries(originals)) await writeFuseFile(lower, path, encoder.encode(text));
  const upper = createMemoryFuseFileSystem();
  const fs = createOverlayFuseFileSystem({ lower, upper });
  const originalEntries = await readFuseDirectory(lower, "/");
  const shell = new Shell({ fs: fs, cwd: "/", commands: new CommandRegistry([
    ...createApplyPatchCommands(), ...createSplitCommands(), ...createCsplitCommands(), ...createDos2unixCommands(),
  ]) });
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "Buffer")!;
  try {
    Reflect.deleteProperty(globalThis, "Buffer");
    // Memory-backed overlays support conditional writes without changing lower files.
    const patch = await shell.exec("apply_patch", { stdin: patchInput });
    assert.equal(patch.exitCode, 0, patch.stderr);
    assert.equal(patch.stdout, "Success. Updated the following files:\nM /patch.txt\nA /added.txt\n");
    assert.equal(patch.stderr, "");
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => Buffer.from(entry.name).toString("utf8")).sort(), ["added.txt", "dos.txt", "lines.txt", "patch.txt", "unix.txt"]);
    assert.deepEqual(await readFuseDirectory(lower, "/"), originalEntries);
    assert.deepEqual((await readFuseDirectory(upper, "/")).map(entry => Buffer.from(entry.name).toString("utf8")).sort(), ["added.txt", "patch.txt"]);
    assert.deepEqual(await readFuseFile(fs, "/added.txt"), encoder.encode("added\n"));
    assert.deepEqual(await readFuseFile(upper, "/added.txt"), encoder.encode("added\n"));
    assert.deepEqual(await readFuseFile(upper, "/patch.txt"), encoder.encode("new\n"));
    for (const [path, text] of Object.entries(originals)) {
      assert.deepEqual(await readFuseFile(fs, path), encoder.encode(path === "/patch.txt" ? "new\n" : text), path);
      assert.deepEqual(await readFuseFile(lower, path), encoder.encode(text), path);
    }
    for (const [script, stdin] of [
      ["split -l 1 /lines.txt /split_", ""],
      ["csplit /lines.txt '/---/'", ""],
      [`dos2unix ${keepDate ? "-k " : ""}/dos.txt`, ""],
      [`unix2dos ${keepDate ? "-k " : ""}/unix.txt`, ""],
    ] as const) {
      const result = await shell.exec(script, { stdin });
      assert.equal(result.exitCode, 0, `${script}: ${result.stderr}`);
    }
    for (const [path, text] of Object.entries({
      "/patch.txt": "new\n", "/added.txt": "added\n", "/split_aa": "one\n", "/split_ab": "---\n", "/split_ac": "two\n",
      "/xx00": "one\n", "/xx01": "---\ntwo\n", "/dos.txt": "one\ntwo\n", "/unix.txt": "one\r\ntwo\r\n",
    })) assert.equal(decoder.decode(await readFuseFile(fs, path)), text, path);
    for (const [path, text] of Object.entries(originals)) assert.equal(decoder.decode(await readFuseFile(lower, path)), text, path);
    assert.ok((await readFuseDirectory(fs, "/")).every(entry => !Buffer.from(entry.name).toString("utf8").startsWith(".line-ending-")));
    assert.equal(globalThis.Buffer, undefined);
  } finally {
    Object.defineProperty(globalThis, "Buffer", descriptor);
    await shell.dispose();
  }
});

test("xan reports usage and missing-file diagnostics without global Buffer", async () => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()), cwd: "/", commands: new CommandRegistry(createXanCommands()) });
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "Buffer")!;
  try {
    Reflect.deleteProperty(globalThis, "Buffer");
    for (const [script, diagnostic] of [
      ["xan count /missing.csv", "/missing.csv"],
      ["xan --invalid", "expected a CSV subcommand (use xan --help)"],
    ] as const) {
      const result = await shell.exec(script);
      assert.equal(result.exitCode, 1);
      assert.ok(result.stderr.includes(diagnostic), result.stderr);
      assert.ok(!result.stderr.includes("internal error"), result.stderr);
    }
    assert.equal(globalThis.Buffer, undefined);
  } finally {
    Object.defineProperty(globalThis, "Buffer", descriptor);
    await shell.dispose();
  }
});

test("zero-argument document plugins execute their default engines", async () => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()), cwd: "/", commands: new CommandRegistry() })
    .use(docxCommands()).use(pptxCommands());
  try {
    for (const name of ["docx", "pptx"]) {
      const result = await shell.exec(`${name} --help`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.ok(result.stdout.includes(name), result.stdout);
    }
  } finally { await shell.dispose(); }
});
