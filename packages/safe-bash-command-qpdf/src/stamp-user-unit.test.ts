import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, cosNumber, dictGet, dictSet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand, runQpdfCli } from "./index.js";

// Native qpdf placement, composed with its stamp Form matrix. The first two
// unequal-unit cases also have independently rendered PDFium pixel bounds.
for (const [targetUnit, sourceUnit, matrix, indirect] of [
  [3, 1, "0.333333 0 0 0.333333 133.333333 86.666667"],
  [1, 2, "2 0 0 2 50 20"],
  [1, 4, "2.5 0 0 2.5 25 0"], // Physical stamp is oversized: shrink to fit.
  [3, 3, "1 0 0 1 100 60"],
  [3, 1, "0.333333 0 0 0.333333 133.333333 86.666667", true],
  [undefined, undefined, "1 0 0 1 100 60"],
] as const) for (const mode of ["overlay", "underlay"]) {
  it(`${mode} preserves physical stamp size: target=${targetUnit}, source=${sourceUnit}, indirect=${indirect ?? false}`, async () => {
    const base = PdfDocument.create(), stamp = PdfDocument.create();
    const page = base.addPage([300, 200]), other = stamp.addPage([100, 80]);
    if (targetUnit !== undefined) dictSet(page.dict, "UserUnit", indirect ? base.cos.allocateObject(cosNumber(targetUnit)) : cosNumber(targetUnit));
    if (sourceUnit !== undefined) dictSet(other.dict, "UserUnit", indirect ? stamp.cos.allocateObject(cosNumber(sourceUnit)) : cosNumber(sourceUnit));
    const targetContent = "0 0 1 rg 10 10 20 20 re f", sourceContent = "0 1 0 rg 5 5 20 12 re f";
    page.setRawContentStream(Buffer.from(targetContent));
    other.setRawContentStream(Buffer.from(sourceContent));
    const input = base.save(), source = stamp.save();
    const args = ["in.pdf", "out.pdf", `--${mode}`, "stamp.pdf", "--"];
    const files = new Map([["in.pdf", input], ["stamp.pdf", source]]);
    assert.deepEqual(await runQpdfCli(args, files), { exitCode: 0, stdout: "", stderr: "" });
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch");
    await writeFuseFile(fs, "/in.pdf", input);
    await writeFuseFile(fs, "/stamp.pdf", source);
    const carrier = createCommandArguments(args);
    const result = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier,
      cwd: "/", env: { TMPDIR: "/scratch" }, fs, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() { assert.fail("Unexpected stdout"); } },
      stderr: { async write(bytes) { assert.fail(Buffer.from(bytes).toString()); } } });
    assert.equal(result.exitCode, 0);
    const target = `q\n1 0 0 1 0 0 cm\n/QTgt Do\nQ\n`, overlay = `q\n${matrix} cm\n0 0 100 80 re W n\n${sourceContent}\nQ\n`;
    for (const bytes of [files.get("out.pdf")!, await readFuseFile(fs, "/out.pdf")]) {
      const document = PdfDocument.load(bytes), output = document.getPage(0);
      assert.equal(Buffer.from(output.getRawContentStream()).toString(), mode === "overlay" ? target + overlay : overlay + target);
      const forms = document.cos.resolveDict(dictGet(output.getResourcesDict(), "XObject"))!;
      const form = document.cos.resolve(dictGet(forms, "QTgt"));
      assert.equal(form?.kind, "stream");
      if (form?.kind !== "stream") throw new Error("Missing target form");
      assert.equal(Buffer.from(document.cos.decodeStream(form)).toString(), targetContent);
      const unit = document.cos.resolve(dictGet(output.dict, "UserUnit"));
      assert.equal(unit?.kind === "number" ? unit.value : undefined, targetUnit);
    }
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  });
}
