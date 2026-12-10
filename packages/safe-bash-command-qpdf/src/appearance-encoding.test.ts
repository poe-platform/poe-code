import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosBool, cosString, dictGet, dictSet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

const fixture = new Uint8Array(readFileSync(new URL("../../../tests/fixtures/media/form-need-appearances.pdf", import.meta.url)));
for (const route of ["command", "async", "sync"]) for (const scenario of ["unsupported", "ascii", "existing"]) {
  it(`${route}: handles ${scenario} form appearance encoding atomically`, async () => {
    const doc = PdfDocument.load(fixture);
    const form = doc.cos.resolveDict(dictGet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm"))!;
    const fields = doc.cos.resolveArray(dictGet(form, "Fields"))!;
    const field = doc.cos.resolveDict(fields.items[0])!;
    dictSet(field, "V", cosString(scenario === "ascii" ? "salad" : "salad ÷πʬ"));
    dictSet(form, "NeedAppearances", cosBool(scenario !== "existing"));
    const input = doc.save(), original = input.slice();
    const sentinel = new TextEncoder().encode("QA destination intact\n");
    const args = ["--generate-appearances", "in.pdf", "out.pdf"];
    let result, output: Uint8Array;
    if (route === "command") {
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/scratch");
      await writeFuseFile(fs, "/in.pdf", input);
      await writeFuseFile(fs, "/out.pdf", sentinel);
      const carrier = createCommandArguments(args), errors: Uint8Array[] = [];
      const executed = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier,
        cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(bytes) { errors.push(bytes); } } });
      result = { ...executed, stderr: Buffer.concat(errors).toString() };
      output = await readFuseFile(fs, "/out.pdf");
      assert.deepEqual(await readFuseFile(fs, "/in.pdf"), original);
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    } else {
      const files = new Map([["in.pdf", input], ["out.pdf", sentinel]]);
      result = await (route === "sync" ? runQpdfCliSync : runQpdfCli)(args, files);
      output = files.get("out.pdf")!;
      assert.deepEqual(files.get("in.pdf"), original);
    }
    if (scenario === "unsupported") {
      assert.equal(result.exitCode, 2);
      assert.equal(result.stderr, 'qpdf: in.pdf: Form font cannot encode "π"\n');
      assert.deepEqual(output, sentinel);
    } else {
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(PdfDocument.load(output).getPageCount(), 1);
    }
  });
}
