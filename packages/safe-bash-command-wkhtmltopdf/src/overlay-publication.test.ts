import { writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem, createOverlayFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, type CommandContext} from "safe-bash-contracts/command";
import {toByteSource} from "safe-bash-contracts/io";
import {createWkhtmltopdfCommand} from "./command.js";

for (const existing of ["absent", "lower", "upper"] as const) {
  it(`publishes PDF to an overlay with ${existing} output`, async () => {
    const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
    const encode = (text: string) => new TextEncoder().encode(text);
    await writeFuseFile(lower, "/page.html", encode("<h1>Orchard</h1><p>A report</p>"));
    if (existing !== "absent") await writeFuseFile(existing === "lower" ? lower : upper, "/page.pdf", encode("original"));
    const fs = createOverlayFuseFileSystem({lower, upper});
    const args = createCommandArguments(["/page.html", "/page.pdf"]);
    const errors: string[] = [], cleanups: (() => void | Promise<void>)[] = [];
    const context: CommandContext = {command: "wkhtmltopdf", args: args.args, argumentValues: args, cwd: "/", env: {}, fs:fs,
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {errors.push(new TextDecoder().decode(bytes));}}, registerCleanup(cleanup) {cleanups.push(cleanup);}};
    try {
      assert.equal((await createWkhtmltopdfCommand().execute(context)).exitCode, 0, errors.join(""));
      assert.ok(new TextDecoder().decode(await readFuseFile(fs, "/page.pdf")).startsWith("%PDF-"));
      assert.deepEqual(await readFuseFile(upper, "/page.pdf"), await readFuseFile(fs, "/page.pdf"));
      if (existing === "lower") assert.equal(new TextDecoder().decode(await readFuseFile(lower, "/page.pdf")), "original");
    } finally {for (const cleanup of cleanups.reverse()) await cleanup();}
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["page.html", "page.pdf"]);
  });
}
