import { readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, dictGet, dictSet } from "@poe-code/pdf-ast";
import { createPdfinfoCommand, inspectPdfBytes } from "./index.js";

for (const indirect of [false, true]) {
  for (const retained of [false, true]) {
    for (const includeText of [false, true]) {
      it(`prints array MCIDs in child order (indirect=${indirect}, retained=${retained}, text=${includeText})`, async () => {
        const doc = PdfDocument.create();
        const page = doc.addPage();
        page.setRawContentStream(
          "q /P << /MCID 0 >> BDC Q BT (Hello heading) Tj ET EMC " +
          "q /P << /MCID 1 >> BDC Q BT (Body text here) Tj ET EMC"
        );
        const kids = cosArray([
          cosDict({ S: cosName("P"), K: cosArray([cosNumber(0)]) }),
          cosDict({ S: cosName("P"), K: cosNumber(1) }),
          cosDict({ S: cosName("P"), K: cosArray([
            cosNumber(1),
            doc.cos.allocateObject(cosDict({ S: cosName("Span"), K: cosNumber(0) })),
            cosDict({ Type: cosName("MCR"), MCID: cosNumber(1) }),
            cosNumber(0),
          ]) }),
        ]);
        if (indirect) {
          for (const child of kids.items) {
            if (child.kind !== "dict") continue;
            dictSet(child, "K", doc.cos.allocateObject(dictGet(child, "K")!));
          }
        }
        dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "StructTreeRoot", cosDict({
          Type: cosName("StructTreeRoot"),
          K: cosDict({ S: cosName("Document"), Pg: page.ref, K: kids }),
        }));
        const bytes = doc.save();
        const args = [includeText ? "-struct-text" : "-struct", "in.pdf"];
        const expected = {
          exitCode: 0,
          stderr: "",
          stdout: includeText
            ? 'Document\n  P (block)\n    "Hello heading"\n  P (block)\n    "Body text here"\n  P (block)\n    "Body text here"\n    Span (inline)\n      "Hello heading"\n    "Body text here"\n    "Hello heading"\n'
            : "Document\n  P (block)\n  P (block)\n  P (block)\n    Span (inline)\n",
        };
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
        assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, expected);
        assert.deepEqual(await readFuseDirectory(fs, "/tmp"), []);
      });
    }
  }
}
