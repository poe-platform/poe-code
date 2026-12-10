import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosStream, dictSet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

for (const mode of ["print", "screen", "all"]) {
  for (const backend of ["sync", "async", "retained"]) {
    it(`defaults omitted annotation flags to zero in ${mode} mode (${backend})`, async () => {
      for (const flags of [undefined, 0, 4]) {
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
        assert.deepEqual(words, mode === "print" && flags !== 4 ? ["Total", "125.00"] : ["Total", "125.00", "VOID"], `flags=${flags}`);
      }
    });
  }
}
