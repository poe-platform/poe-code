import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { PdfDocument, cosStream, dictGet, dictSet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftotextCommand, extractPdfToTextBytes, runPdftotextCli } from "./index.js";

for (const matrix of ["-1 0 0 1", "1 0 0 1", "-1 0 0 -1"]) {
  for (const ascii of [false, true]) for (const mode of ["default", "-layout", "-raw", "-bbox", "-bbox-layout"]) {
    test(`mirrored text order and word boundaries: ${matrix}, ascii=${ascii}, ${mode}`, async () => {
      const document = PdfDocument.load(await readFile(new URL("./fixtures/hebrew-mirrored.pdf", import.meta.url)));
      const page = document.getPage(0);
      page.setRawContentStream(`BT /F1 12 Tf ${matrix} 50 40 Tm [<01>5<05>] TJ ET`);
      if (ascii) {
        const fonts = document.cos.resolveDict(dictGet(page.getResourcesDict(), "Font"))!;
        const font = document.cos.resolveDict(dictGet(fonts, "F1"))!;
        dictSet(font, "ToUnicode", document.cos.allocateObject(cosStream(new TextEncoder().encode(
          "begincmap\n1 begincodespacerange\n<00> <FF>\nendcodespacerange\n2 beginbfchar\n<01> <0041>\n<05> <0042>\nendbfchar\nendcmap"
        ))));
      }
      const input = document.save(), original = input.slice(), flags = mode === "default" ? [] : [mode];
      const args = [...flags, "/input.pdf", "-"];
      const sync = extractPdfToTextBytes(input, flags);
      const asyncResult = await runPdftotextCli(args, new Map([["/input.pdf", input]]));
      const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.pdf", input);
      const carrier = createCommandArguments(args), chunks: Uint8Array[] = [];
      const command = await createPdftotextCommand().execute({
        command: "pdftotext", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
        stdin: (async function* () {})(), signal: new AbortController().signal,
        stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
        stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
      });
      for (const result of [sync, asyncResult, command]) assert.equal(result.exitCode, 0);
      const reflected = matrix === "-1 0 0 1", raw = mode === "-raw";
      // Native Poppler 26.08.0: source-order raw words, spatial-order normal text.
      const expected = ascii ? reflected ? raw ? "A B" : "BA" : "AB"
        : reflected ? raw ? "\u202bן\u202c \u202bב\u202c" : "\u202bןב\u202c" : "\u202bבן\u202c";
      for (const output of [sync.output, asyncResult.output, Buffer.concat(chunks).toString()]) {
        if (mode.startsWith("-bbox")) {
          const words = output.split("\n").map(line => line.trim()).filter(line => line.startsWith("<word "));
          if (reflected) {
            assert.deepEqual(words, [
              `<word xMin="40.028000" yMin="147.172000" xMax="46.532000" yMax="163.516000">${ascii ? "B" : "ב"}</word>`,
              `<word xMin="46.472000" yMin="147.172000" xMax="50.000000" yMax="163.516000">${ascii ? "A" : "ן"}</word>`
            ]);
          } else {
            assert.equal(words.length, 1);
            assert.ok(words[0]!.endsWith(`>${ascii ? "AB" : "ןב"}</word>`), output);
          }
        } else assert.equal(output.trim(), expected);
      }
      assert.deepEqual(input, original);
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), original);
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    });
  }
}
