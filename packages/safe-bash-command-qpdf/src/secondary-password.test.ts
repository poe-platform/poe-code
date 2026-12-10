import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

const doc = PdfDocument.create();
doc.addPage();
const input = doc.save();
const encrypted = doc.save({ encrypt: { userPassword: "reader", ownerPassword: "owner" } });
const original = new TextEncoder().encode("existing output");

for (const path of ["buffered", "sync", "retained"]) {
  for (const operation of ["pages", "empty", "collate", "overlay", "underlay", "attachments"]) {
    for (const password of [undefined, "wrong", "reader"]) {
      it(`${path}: ${operation} secondary input with ${password ?? "no"} password`, async () => {
        const credential = password === undefined ? [] : [`--password=${password}`];
        const args = operation === "pages" || operation === "empty" || operation === "collate"
          ? [operation === "empty" ? "--empty" : "in.pdf", ...(operation === "collate" ? ["--collate"] : []), "--pages", ...(operation === "empty" ? [] : ["."]), "encrypted.pdf", ...credential, "1", "--", "out.pdf"]
          : ["in.pdf", operation === "attachments" ? "--copy-attachments-from" : `--${operation}`, "encrypted.pdf", ...credential, "--", "out.pdf"];
        const files = new Map([["in.pdf", input], ["encrypted.pdf", encrypted], ["out.pdf", original]]);
        const success = password === "reader";
        const expectedError = success ? "" : "qpdf: encrypted.pdf: invalid password\n";
        if (path === "retained") {
          const fs = createMemoryFuseFileSystem();
          await mkdirFusePath(fs, "/scratch");
          for (const [name, bytes] of files) await writeFuseFile(fs, `/${name}`, bytes);
          const carrier = createCommandArguments(args), errors: Uint8Array[] = [];
          const result = await createQpdfCommand().execute({
            command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write() { assert.fail("unexpected stdout"); } },
            stderr: { async write(bytes: Uint8Array) { errors.push(bytes.slice()); } }
          });
          assert.equal(result.exitCode, success ? 0 : 2);
          assert.equal(Buffer.concat(errors).toString(), expectedError);
          for (const name of files.keys()) files.set(name, await readFuseFile(fs, `/${name}`));
          assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
        } else {
          const result = await (path === "sync" ? runQpdfCliSync : runQpdfCli)(args, files);
          assert.deepEqual(result, { exitCode: success ? 0 : 2, stdout: "", stderr: expectedError });
        }
        assert.deepEqual(files.get("in.pdf"), input);
        assert.deepEqual(files.get("encrypted.pdf"), encrypted);
        if (success) assert.equal(PdfDocument.load(files.get("out.pdf")!).pageCount, operation === "pages" || operation === "collate" ? 2 : 1);
        else assert.deepEqual(files.get("out.pdf"), original);
      });
    }
  }
}
