import { statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { createQpdfCommand, type QpdfCommandOptions } from "./index.js";

for (const limits of [{ maxInputBytes: 1 }, { maxOutputBytes: 1 }]) {
  it(`enforces configured ${Object.keys(limits)[0]} before publication`, async () => {
    const fs = createMemoryFuseFileSystem();
    const doc = PdfDocument.create(); doc.addPage(); await writeFuseFile(fs, "/in.pdf", doc.save());
    const carrier = createCommandArguments(["/in.pdf", "/out.pdf"]);
    const context = { command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: {},
      signal: new AbortController().signal, registerCleanup() {},
      stdin: { async *[Symbol.asyncIterator]() {} }, stdout: { async write() {} }, stderr: { async write() {} },
      fs:fs
    } as unknown as CommandContext;
    await assert.rejects(async () => createQpdfCommand({ limits } as QpdfCommandOptions).execute(context), /limit/i);
    await assert.rejects(statFusePath(fs, "/out.pdf"), { code: "ENOENT" });
  });
}
