import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem, createOverlayFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, type CommandContext} from "safe-bash-contracts/command";
import {toByteSource} from "safe-bash-contracts/io";
import {createMmdcCommand} from "./index.js";

for (const existing of ["absent", "lower", "upper"] as const) {
  it(`publishes SVG to an overlay with ${existing} output`, async () => {
    const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
    const encode = (text: string) => new TextEncoder().encode(text);
    await writeFuseFile(lower, "/diagram.mmd", encode("flowchart TD; A --> B"));
    if (existing !== "absent") await writeFuseFile((existing === "lower" ? lower : upper), "/diagram.svg", encode("original"));
    const fs = createOverlayFuseFileSystem({lower, upper});
    const args = createCommandArguments(["-i", "/diagram.mmd", "-o", "/diagram.svg"]);
    const errors: string[] = [], cleanups: (() => void | Promise<void>)[] = [];
    const context: CommandContext = {command: "mmdc", args: args.args, argumentValues: args, cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {errors.push(new TextDecoder().decode(bytes));}}, registerCleanup(cleanup) {cleanups.push(cleanup);}};
    try {
      assert.equal((await createMmdcCommand().execute(context)).exitCode, 0, errors.join(""));
      assert.ok(new TextDecoder().decode(await readFuseFile(fs, "/diagram.svg")).includes("<svg"));
      assert.deepEqual(await readFuseFile(upper, "/diagram.svg"), await readFuseFile(fs, "/diagram.svg"));
      if (existing === "lower") assert.equal(new TextDecoder().decode(await readFuseFile(lower, "/diagram.svg")), "original");
    } finally {for (const cleanup of cleanups.reverse()) await cleanup();}
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["diagram.mmd", "diagram.svg"]);
  });
}
