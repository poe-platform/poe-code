import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

for (const option of ["--linearise", "--bogus", "--bogus=value", "-x"]) {
  for (const encryption of [false, true]) for (const target of ["new.pdf", "existing.pdf", "-", "--replace-input"]) {
    it(`rejects ${encryption ? "encryption " : ""}${option} before writing ${target}`, async () => {
      const document = PdfDocument.create();
      document.addPage();
      const input = document.save();
      const original = new TextEncoder().encode("existing output");
      const expected = { exitCode: 2, stdout: "", stderr: `qpdf: unrecognized argument ${option}${encryption ? " (256-bit-encryption options must be terminated with --)" : ""}\n` };
      const flags = encryption ? ["--encrypt", "reader", "owner", "256", "--print=none", option, "--"] : [option];
      for (const args of [[...flags, "in.pdf", target], ["in.pdf", target, ...flags]]) {
        for (const run of [runQpdfCli, runQpdfCliSync]) {
          const files = new Map([["in.pdf", input], ["existing.pdf", original]]);
          const before = new Map(files);
          assert.deepEqual(await run(args, files), expected);
          assert.deepEqual(files, before);
        }
        const fs = createMemoryFuseFileSystem();
        await writeFuseFile(fs, "/in.pdf", input);
        await writeFuseFile(fs, "/existing.pdf", original);
        const carrier = createCommandArguments(args), stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
        const result = await createQpdfCommand().execute({
          command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: {}, fs: fs,
          signal: new AbortController().signal, stdin: (async function* () {})(),
          stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } },
          stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } }
        });
        assert.deepEqual({ exitCode: result.exitCode, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() }, expected);
        assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
        assert.deepEqual(await readFuseFile(fs, "/existing.pdf"), original);
        assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["existing.pdf", "in.pdf"]);
      }
    });
  }
}
