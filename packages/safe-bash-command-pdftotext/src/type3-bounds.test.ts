import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument, cosStream, dictSet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftotextCommand, extractPdfToTextBytes, runPdftotextCli } from "./index.js";

const original = readFileSync(new URL("../../pdf-ast/src/fixtures/pdfjs-issue14953.pdf", import.meta.url));
for (const mode of ["-bbox", "-bbox-layout"]) {
  for (const [size, xMax, yMin, yMax] of [
    [20, "170.865905", "4.946130", "39.230373"],
    [10, "90.432952", "17.473065", "34.615187"],
  ] as const) {
    it(`${mode} matches Poppler Type3 bounds at ${size}pt through all extraction APIs`, async () => {
      let input: Uint8Array = original;
      if (size === 10) {
        const doc = PdfDocument.load(original), page = doc.getPage(0);
        dictSet(page.dict, "Contents", doc.cos.allocateObject(cosStream(new TextEncoder().encode(
          "BT 10 20 TD /F1 10 Tf <0102030405060708000a0b0c0d0e0f> Tj ET"
        ))));
        input = doc.save();
      }
      const before = Uint8Array.from(input), args = [mode, "input.pdf", "-"];
      const expected = `<word xMin="10.000000" yMin="${yMin}" xMax="${xMax}" yMax="${yMax}">XLMMXXMLaH,Pmu</word>`;
      const direct = extractPdfToTextBytes(input, [mode]);
      const sdk = await runPdftotextCli(args, new Map([["input.pdf", input]]));
      const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.pdf", input);
      const carrier = createCommandArguments(args), stdout: Uint8Array[] = [];
      const result = await createPdftotextCommand().execute({
        command: "pdftotext", args: carrier.args, argumentValues: carrier, cwd: "/", env: {}, fs: fs,
        stdin: (async function* () {})(), signal: new AbortController().signal,
        stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } },
        stderr: { async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); } }
      });
      assert.equal(result.exitCode, 0);
      for (const extracted of [direct, sdk]) {
        assert.equal(extracted.exitCode, 0);
        assert.equal(extracted.stderr, "");
        assert.ok(extracted.output.includes(expected), extracted.output);
      }
      assert.ok(Buffer.concat(stdout).toString().includes(expected));
      assert.equal(Buffer.compare(input, before), 0);
      assert.equal(Buffer.compare(await readFuseFile(fs, "/input.pdf"), before), 0);
    });
  }
}
