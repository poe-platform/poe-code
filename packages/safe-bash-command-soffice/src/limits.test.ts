import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, statFusePath } from "@poe-code/safe-fs/core";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { createSofficeCommand, createLibreofficeCommand, type SofficeCommandOptions } from "./index.js";

for (const factory of [createSofficeCommand, createLibreofficeCommand]) for (const limits of [{ maxInputBytes: 1 }, { maxOutputBytes: 1 }]) {
  it(`enforces configured ${Object.keys(limits)[0]} before publication`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/in.txt", new TextEncoder().encode("hello"));
    const carrier = createCommandArguments(["--headless", "--convert-to", "pdf", "/in.txt"]);
    const context = { command: "soffice", args: carrier.args, argumentValues: carrier, cwd: "/", env: {},
      signal: new AbortController().signal, registerCleanup() {},
      stdin: { async *[Symbol.asyncIterator]() {} }, stdout: { async write() {} }, stderr: { async write() {} },
      fs
    } as unknown as CommandContext;
    await assert.rejects(async () => factory({ limits } as SofficeCommandOptions).execute(context), /limit/i);
    await assert.rejects(statFusePath(fs, "/in.pdf"), {code:"ENOENT"});
  });
}
