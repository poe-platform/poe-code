import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosDict, cosName, dictSet } from "@poe-code/pdf-ast";
import { createPdfinfoCommand, inspectPdfBytes, runPdfinfoCli } from "./index.js";

for (const marked of [undefined, false, true]) {
  for (const withStructure of [false, true]) {
    for (const retained of [false, true]) {
      it(`reports Tagged from MarkInfo (Marked=${marked}, structure=${withStructure}, retained=${retained})`, async () => {
        const doc = PdfDocument.create();
        doc.addPage();
        const root = doc.cos.resolveDict(doc.cos.rootRef)!;
        if (marked !== undefined) {
          dictSet(root, "MarkInfo", cosDict({ Marked: { kind: "boolean", value: marked } }));
        }
        if (withStructure) {
          dictSet(root, "StructTreeRoot", cosDict({ Type: cosName("StructTreeRoot") }));
        }
        const bytes = doc.save();
        let result;
        if (retained) {
          const fs = createMemoryFileSystem();
          await fs.writeFile("/in.pdf", bytes);
          let stdout = "", stderr = "";
          const outcome = await createPdfinfoCommand().execute({
            command: "pdfinfo", args: ["in.pdf"], cwd: "/", env: {}, fs: fs.fuse!,
            signal: new AbortController().signal,
            stdin: { async *[Symbol.asyncIterator]() {} },
            stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
            stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
          });
          result = { exitCode: outcome.exitCode, stdout, stderr };
          assert.deepEqual(await fs.readFile("/in.pdf"), bytes);
        } else {
          result = inspectPdfBytes(bytes);
          assert.deepEqual(await runPdfinfoCli(["in.pdf"], new Map([["in.pdf", bytes]])), result);
        }
        assert.equal(result.exitCode, 0);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout.split("\n").find(line => line.startsWith("Tagged:")), `Tagged:          ${marked === true ? "yes" : "no"}`);
      });
    }
  }
}
