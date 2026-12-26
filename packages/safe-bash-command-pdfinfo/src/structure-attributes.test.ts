import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosString, dictSet } from "@poe-code/pdf-ast";
import { createPdfinfoCommand, runPdfinfoCli } from "./index.js";

for (const flag of ["-struct", "-struct-text"]) {
  for (const retained of [false, true]) {
    for (const indirect of [false, true]) {
      it(`${flag} prints structure IDs, titles and attributes (retained=${retained}, indirect=${indirect})`, async () => {
        const doc = PdfDocument.create(); doc.addPage();
        const layout = cosDict({
          O: cosName("Layout"), Placement: cosName("Block"),
          SpaceBefore: cosNumber(0.24), TextAlign: cosName("Center"),
        });
        const element = cosDict({
          S: cosName("P"),
          ID: indirect ? doc.cos.allocateObject(cosString("para-1")) : cosString("para-1"),
          T: indirect ? doc.cos.allocateObject(cosString("Intro")) : cosString("Intro"),
          R: indirect ? doc.cos.allocateObject(cosNumber(2)) : cosNumber(2),
          A: indirect ? doc.cos.allocateObject(cosArray([
            doc.cos.allocateObject(layout), cosNumber(0),
            cosDict({ O: cosName("Layout"), BBox: cosArray([0, 10, 20, 30].map(value => cosNumber(value))) }),
          ])) : layout,
          ActualText: cosString("Body text"),
        });
        dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "StructTreeRoot", cosDict({
          K: cosDict({ S: cosName("Document"), K: cosArray([
            element,
            cosDict({ S: cosName("Span"), ID: cosString(""), T: cosString(""), A: cosDict({ O: cosName("Layout") }) }),
            cosDict({ S: cosName("P"), ID: cosNumber(1), T: cosName("Invalid"), A: cosNumber(0) }),
          ]) }),
        }));
        const bytes = doc.save(), args = [flag, "in.pdf"];
        const expected = {
          exitCode: 0, stderr: "",
          stdout: 'Document\n  P <para-1> "Intro" r2 (block):\n' +
            '     /Placement /Block\n     /SpaceBefore 0.24\n     /TextAlign /Center\n' +
            (indirect ? '     /BBox [0 10 20 30]\n' : '') +
            (flag === "-struct-text" ? '    "Body text"\n' : '') +
            '  Span <> "" (inline)\n  P (block)\n',
        };
        if (!retained) {
          assert.deepEqual(await runPdfinfoCli(args, new Map([["in.pdf", bytes]])), expected);
          return;
        }
        const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/in.pdf", bytes);
        let stdout = "", stderr = "";
        const result = await createPdfinfoCommand().execute({
          command: "pdfinfo", args, cwd: "/", env: {}, fs: fs,
          signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {} },
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
        });
        assert.deepEqual({ ...result, stdout, stderr }, expected);
      });
    }
  }
}
