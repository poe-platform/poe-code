import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosStream, dictSet } from "@poe-code/pdf-ast";
import { createPdfinfoCommand, inspectPdfBytes, runPdfinfoCli } from "./index.js";

// PDF MCR contract: /Stm identifies the stream containing /MCID, independently
// of the page's own marked content. Form resources belong to that stream.
for (const ownResources of [true, false]) {
  for (const route of ["command", "buffered", "sync"] as const) {
    it(`selects MCR stream text and resources (${route}, own resources=${ownResources})`, async () => {
      const doc = PdfDocument.create(), page = doc.addPage();
      page.setRawContentStream("/P << /MCID 0 >> BDC BT (page) Tj ET EMC");
      const resources = cosDict({
        Properties: cosDict({ Marked: cosDict({ MCID: cosNumber(0) }) }),
        Font: cosDict({ F: cosDict({ Subtype: cosName("Type1"), BaseFont: cosName("Helvetica"),
          Encoding: cosDict({ Differences: cosArray([cosNumber(1), cosName("Z")]) }) }) }),
      });
      if (!ownResources) dictSet(page.pageDict, "Resources", resources);
      const form = doc.cos.allocateObject(cosStream(new TextEncoder().encode("/P /Marked BDC BT /F 12 Tf <01> Tj ET EMC"), { dict: cosDict({
        Type: cosName("XObject"), Subtype: cosName("Form"), BBox: cosArray([0, 0, 100, 100].map(value => cosNumber(value))),
        ...(ownResources ? { Resources: resources } : {}),
      }) }));
      dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "StructTreeRoot", cosDict({ K: cosDict({
        S: cosName("P"), Pg: page.ref, K: cosArray([
          cosDict({ Type: cosName("MCR"), MCID: cosNumber(0), Stm: form }),
          cosDict({ Type: cosName("MCR"), MCID: cosNumber(0) }),
          cosNumber(0),
        ]),
      }) }));
      const bytes = doc.save(), args = ["-struct-text", "in.pdf"];
      let stdout = "", stderr = "", exitCode: number;
      if (route === "command") {
        const fs = createMemoryFuseFileSystem();
        await writeFuseFile(fs, "/in.pdf", bytes);
        ({ exitCode } = await createPdfinfoCommand().execute({
          command: "pdfinfo", args, cwd: "/", env: {}, fs,
          signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {} },
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
        }));
        assert.deepEqual(await readFuseDirectory(fs, "/tmp"), []);
      } else {
        ({ stdout, stderr, exitCode } = route === "sync"
          ? inspectPdfBytes(bytes, args)
          : await runPdfinfoCli(args, new Map([["in.pdf", bytes]])));
      }
      assert.deepEqual({ exitCode, stdout, stderr }, {
        exitCode: 0, stdout: 'P (block)\n  "Z"\n  "page"\n  "page"\n', stderr: "",
      });
    });
  }
}
