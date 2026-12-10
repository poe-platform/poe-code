import { readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosStream, cosString, dictSet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftotextCommand, createPdftohtmlCommand, runPdftotextCli, runPdftohtmlCli } from "./index.js";

for (const partialMap of [false, true]) {
  for (const html of [false, true]) {
    test(`extracts registered CID text without inventing Unicode: html=${html}, partialMap=${partialMap}`, async () => {
      const document = PdfDocument.create(), page = document.addPage([200, 100]);
      const font = cosDict({ Subtype: cosName("Type0"), BaseFont: cosName("Helvetica"), Encoding: cosName("Identity-H"),
        DescendantFonts: cosArray([cosDict({ Subtype: cosName("CIDFontType0"), DW: cosNumber(600),
          CIDSystemInfo: cosDict({ Registry: cosString("Adobe"), Ordering: cosString("Japan1"), Supplement: cosNumber(4) }) })]),
        ...(partialMap ? { ToUnicode: document.cos.allocateObject(cosStream(new TextEncoder().encode(
          "begincodespacerange <0000> <ffff> endcodespacerange beginbfchar <0029> <00660069> endbfchar"
        ))) } : {}),
      });
      dictSet(page.pageDict, "Resources", cosDict({ Font: cosDict({ F: document.cos.allocateObject(font) }) }));
      page.setRawContentStream("BT /F 10 Tf 10 30 Td <ffff00290046004d004d00500001003800500053004d0045> Tj ET");
      const bytes = document.save(), expected = partialMap ? "fi" : "Hello World";
      const args = [...(html ? ["-xml", "-stdout"] : ["-layout"]), "/input.pdf", ...(html ? [] : ["-"])];
      const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.pdf", bytes);
      const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [], argumentValues = createCommandArguments(args);
      const result = await (html ? createPdftohtmlCommand() : createPdftotextCommand()).execute({
        command: html ? "pdftohtml" : "pdftotext", args: argumentValues.args, argumentValues, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
        stdin: (async function* () {})(), signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
      });
      assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
      const helper = await (html ? runPdftohtmlCli : runPdftotextCli)(args, new Map([["/input.pdf", bytes]]));
      assert.equal(helper.exitCode, 0, helper.stderr);
      for (const output of [Buffer.concat(stdout).toString(), "stdout" in helper ? helper.stdout : helper.output]) {
        if (html) assert.ok(output.includes(`>${expected}</text>`), output);
        else assert.equal(output.trim(), expected);
      }
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    });
  }
}
