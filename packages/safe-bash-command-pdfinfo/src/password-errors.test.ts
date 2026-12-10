import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument } from "@poe-code/pdf-ast";
import {
  createPdfdetachCommand, createPdffontsCommand,
  runPdfdetachCli, runPdfdetachCliSync, runPdffontsCli, runPdffontsCliSync,
} from "./index.js";

for (const revision of [3, 6] as const) {
  const document = PdfDocument.create();
  document.addPage().drawText("Hello", { x: 72, y: 700 });
  const bytes = document.save({ encrypt: { revision, userPassword: "userpw", ownerPassword: "ownerpw" } });
  for (const command of ["pdffonts", "pdfdetach"] as const) {
    for (const mode of ["retained", "async", "sync"] as const) {
      it(`${command} reports password failures and accepts user/owner passwords (revision ${revision}, ${mode})`, async () => {
        for (const passwordArgs of [[], ["-upw", "wrong"], ["-opw", "wrong"], ["-upw", "userpw"], ["-opw", "ownerpw"]]) {
          const valid = passwordArgs[1] === "userpw" || passwordArgs[1] === "ownerpw";
          for (const input of mode === "retained" ? ["in.pdf", "-"] : ["in.pdf"]) {
            const args = [...(command === "pdfdetach" ? ["-list"] : []), ...passwordArgs, input];
            let result;
            if (mode === "retained") {
              const fs = createMemoryFuseFileSystem();
              await writeFuseFile(fs, "/in.pdf", bytes);
              let stdout = "", stderr = "";
              const definition = command === "pdffonts" ? createPdffontsCommand() : createPdfdetachCommand();
              const status = await definition.execute({
                command, args, cwd: "/", env: {}, fs: fs, signal: new AbortController().signal,
                stdin: { async *[Symbol.asyncIterator]() { yield bytes; } },
                stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
                stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
              });
              result = { exitCode: status.exitCode, stdout, stderr };
              assert.deepEqual(await readFuseDirectory(fs, "/tmp"), []);
              assert.deepEqual(await readFuseFile(fs, "/in.pdf"), bytes);
            } else {
              const run = command === "pdffonts"
                ? mode === "sync" ? runPdffontsCliSync : runPdffontsCli
                : mode === "sync" ? runPdfdetachCliSync : runPdfdetachCli;
              result = await run(args, new Map([[input, bytes]]));
            }
            if (valid) {
              assert.equal(result.exitCode, 0);
              assert.equal(result.stderr, "");
              if (command === "pdffonts") assert.ok(result.stdout.includes("Helvetica"));
              else assert.equal(result.stdout, "0 embedded files\n");
            } else {
              assert.deepEqual(result, { exitCode: 1, stdout: "", stderr: "Command Line Error: Incorrect password\n" });
            }
          }
        }
      });
    }
  }
}
