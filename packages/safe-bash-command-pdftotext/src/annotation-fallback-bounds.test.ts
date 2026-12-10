import { readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PdfDocument, cosArray, cosDict, cosRef, dictGet, dictSet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftotextCommand, extractPdfToTextBytes, runPdftotextCli } from "./index.js";

const original = readFileSync(new URL("../../pdf-ast/src/fixtures/qpdf-nontrivial-crypt-filter-decrypted.pdf", import.meta.url));
// Poppler 26.08 reference for qpdf's original attachment appearance, whose
// Resources contains only ProcSet. Adding its explicit Helvetica leaves boxes unchanged.
const words = [
  '<word xMin="72.000000" yMin="54.768000" xMax="141.384000" yMax="76.968000">Potato</word>',
  '<word xMin="72.000000" yMin="376.871111" xMax="94.393108" yMax="389.204444">Click</word>',
  '<word xMin="97.267200" yMin="376.871111" xMax="109.332185" yMax="389.204444">for</word>',
  '<word xMin="112.206277" yMin="376.871111" xMax="169.098831" yMax="389.204444">attachment2</word>',
];

for (const control of ["original", "explicit-font", "no-annotations"]) {
  for (const mode of ["-bbox", "-bbox-layout"]) {
    test(`annotation fallback bounds: ${control}, ${mode}, all execution routes`, async () => {
      const doc = PdfDocument.load(original);
      if (control === "explicit-font") {
        const appearance = doc.cos.resolve(cosRef(20));
        assert.equal(appearance?.kind, "stream");
        if (appearance?.kind !== "stream") throw new Error("Missing appearance");
        const resources = doc.cos.resolveDict(dictGet(appearance.dict, "Resources"))!;
        dictSet(resources, "Font", cosDict({ F1: cosRef(15) }));
      }
      if (control === "no-annotations") dictSet(doc.getPage(0).pageDict, "Annots", cosArray([]));
      const input = control === "original" ? original : doc.save();
      const args = [mode, "input.pdf", "-"];
      const sync = extractPdfToTextBytes(input, [mode]);
      const retained = await runPdftotextCli(args, new Map([["input.pdf", input]]));
      const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.pdf", input);
      const carrier = createCommandArguments(args), chunks: Uint8Array[] = [];
      const command = await createPdftotextCommand().execute({
        command: "pdftotext", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
        stdin: (async function* () {})(), signal: new AbortController().signal,
        stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
        stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
      });
      for (const result of [sync, retained, command]) assert.equal(result.exitCode, 0);
      for (const result of [sync, retained]) assert.equal(result.stderr, "");
      for (const output of [sync.output, retained.output, Buffer.concat(chunks).toString()]) {
        const actual = output.split("\n").map(line => line.trim()).filter(line => line.startsWith("<word "));
        assert.deepEqual(actual, control === "no-annotations" ? words.slice(0, 1) : words);
        if (mode === "-bbox-layout" && control !== "no-annotations") {
          for (const tag of ["line", "block"]) assert.ok(output.includes(`<${tag} xMin="72.000000" yMin="376.871111" xMax="169.098831" yMax="389.204444">`), output);
        }
      }
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    });
  }
}

for (const [flags, expected] of [
  [[], "Potato\n\nClick for attachment2\n\n\f"],
  [["-raw"], "Potato\nClick for attachment2\f"],
  [["-layout"], "Potato\n\n\n\n\nClick for attachment2\n\f"],
] as const) {
  test(`annotation fallback preserves ${flags.join(" ") || "plain"} text`, async () => {
    const sync = extractPdfToTextBytes(original, [...flags]);
    const retained = await runPdftotextCli([...flags, "input.pdf", "-"], new Map([["input.pdf", original]]));
    for (const result of [sync, retained]) {
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.equal(result.output, expected);
    }
  });
}
