import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosStream, dictSet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

for (const mode of ["print", "screen", "all"]) {
  for (const backend of ["sync", "async", "retained"]) {
    it(`respects annotation visibility and omitted flags in ${mode} mode (${backend})`, async () => {
      // Recorded QPDF visibility for print, screen, and all, respectively.
      for (const [flags, visible] of [
        [undefined, [false, true, true]],
        [0, [false, true, true]],
        [1, [false, false, false]],
        [2, [false, false, false]],
        [4, [true, true, true]],
        [32, [false, false, true]],
        [36, [true, false, true]],
        [6, [false, false, false]],
        [3, [false, false, false]]
      ] as const) {
        const doc = PdfDocument.create(), page = doc.addPage([200, 180]);
        page.drawText("Total 125.00", { x: 134, y: 145, size: 10 });
        const appearance = doc.cos.allocateObject(cosStream(Buffer.from("BT /F1 18 Tf 12 22 Td (VOID) Tj ET"), {
          dict: cosDict({ Type: cosName("XObject"), Subtype: cosName("Form"),
            BBox: cosArray([0, 0, 100, 70].map(value => cosNumber(value))), Resources: page.getResourcesDict() })
        }));
        const annotation = cosDict({ Type: cosName("Annot"), Subtype: cosName("Stamp"),
          Rect: cosArray([28, 35, 128, 105].map(value => cosNumber(value))), AP: cosDict({ N: appearance }) });
        if (flags !== undefined) dictSet(annotation, "F", cosNumber(flags));
        dictSet(page.dict, "Annots", cosArray([doc.cos.allocateObject(annotation)]));
        const input = doc.save(), args = ["in.pdf", `--flatten-annotations=${mode}`, "out.pdf"];
        let output: Uint8Array;
        if (backend === "retained") {
          const fs = createMemoryFuseFileSystem();
          await mkdirFusePath(fs, "/scratch");
          await writeFuseFile(fs, "/in.pdf", input);
          const carrier = createCommandArguments(args), errors: Uint8Array[] = [];
          const result = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier,
            cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs, signal: new AbortController().signal,
            stdin: (async function* () {})(), stdout: { async write() {} },
            stderr: { async write(bytes) { errors.push(bytes); } } });
          assert.equal(result.exitCode, 0);
          assert.equal(Buffer.concat(errors).toString(), "");
          output = await readFuseFile(fs, "/out.pdf");
          assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
        } else {
          const files = new Map([["in.pdf", input]]);
          const result = await (backend === "sync" ? runQpdfCliSync : runQpdfCli)(args, files);
          assert.equal(result.exitCode, 0);
          assert.equal(result.stderr, "");
          output = files.get("out.pdf")!;
          assert.deepEqual(files.get("in.pdf"), input);
        }
        const words = PdfDocument.load(output).extractText().split(/\s+/u).filter(Boolean);
        assert.deepEqual(words, visible[["print", "screen", "all"].indexOf(mode)] ? ["Total", "125.00", "VOID"] : ["Total", "125.00"], `flags=${flags}`);
      }
    });
  }
}

for (const mode of ["prnit", ""]) {
  it(`rejects explicit flattening mode ${JSON.stringify(mode)} before changing files`, async () => {
    const doc = PdfDocument.create();
    doc.addPage([200, 180]);
    const input = doc.save(), keep = new TextEncoder().encode("KEEP");
    const args = ["in.pdf", `--flatten-annotations=${mode}`, "out.pdf"];
    const expected = { exitCode: 2, stdout: "", stderr: "qpdf: --flatten-annotations must be given as --flatten-annotations={all,print,screen}\n" };
    for (const run of [runQpdfCliSync, runQpdfCli]) {
      const files = new Map([["in.pdf", input], ["out.pdf", keep]]);
      assert.deepEqual(await run(args, files), expected);
      assert.deepEqual(files.get("in.pdf"), input);
      assert.deepEqual(files.get("out.pdf"), keep);
    }
    const fs = createMemoryFuseFileSystem();
    try {
      await mkdirFusePath(fs, "/scratch");
      await writeFuseFile(fs, "/in.pdf", input);
      await writeFuseFile(fs, "/out.pdf", keep);
      const carrier = createCommandArguments(args), stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
      const result = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier,
        cwd: "/", env: { TMPDIR: "/scratch" }, fs, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write(bytes) { stdout.push(bytes); } },
        stderr: { async write(bytes) { stderr.push(bytes); } } });
      assert.deepEqual({ exitCode: result.exitCode, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() }, expected);
      assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
      assert.deepEqual(await readFuseFile(fs, "/out.pdf"), keep);
    } finally { await fs.destroy(); }
  });
}
