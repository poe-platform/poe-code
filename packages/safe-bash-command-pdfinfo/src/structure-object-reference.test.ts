import { readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosRef, dictSet } from "@poe-code/pdf-ast";
import { createPdfinfoCommand, inspectPdfBytes } from "./index.js";

for (const indirect of [false, true]) {
  for (const retained of [false, true]) {
    for (const includeText of [false, true]) {
      it(`prints object references in structure child order (indirect=${indirect}, retained=${retained}, text=${includeText})`, async () => {
        const doc = PdfDocument.create();
        const page = doc.addPage();
        page.setRawContentStream("/P << /MCID 0 >> BDC BT (link text) Tj ET EMC");
        const annotation = doc.cos.allocateObject(cosDict({ Type: cosName("Annot"), Subtype: cosName("Link") }));
        dictSet(page.pageDict, "Annots", cosArray([annotation]));
        const references = [annotation, cosRef(42, 7)];
        const objects = references.map(Obj => {
          const dictionary = cosDict({ Type: cosName("OBJR"), Obj });
          return indirect ? doc.cos.allocateObject(dictionary) : dictionary;
        });
        dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "StructTreeRoot", cosDict({
          Type: cosName("StructTreeRoot"),
          K: cosDict({ S: cosName("Document"), Pg: page.ref, K: cosArray([
            cosDict({ S: cosName("Link"), K: cosArray([cosDict({ Type: cosName("MCR"), MCID: cosNumber(0) }), ...objects]) }),
            cosDict({ S: cosName("Link"), K: cosNumber(0) }),
          ]) }),
        }));
        const args = [includeText ? "-struct-text" : "-struct", "in.pdf"];
        const text = includeText ? '    "link text"\n' : "";
        const expected = {
          exitCode: 0, stderr: "",
          stdout: `Document\n  Link (inline)\n${text}    Object ${annotation.objectNumber} 0\n    Object 42 7\n  Link (inline)\n${text}`,
        };
        const bytes = doc.save();
        if (!retained) {
          assert.deepEqual(inspectPdfBytes(bytes, args), expected);
          return;
        }
        const fs = createMemoryFuseFileSystem();
        await writeFuseFile(fs, "/in.pdf", bytes);
        let stdout = "", stderr = "";
        const result = await createPdfinfoCommand().execute({
          command: "pdfinfo", args, cwd: "/", env: {}, fs: fs, signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {} },
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
        });
        assert.deepEqual({ ...result, stdout, stderr }, expected);
        assert.deepEqual(await readFuseDirectory(fs, "/tmp"), []);
      });
    }
  }
}
