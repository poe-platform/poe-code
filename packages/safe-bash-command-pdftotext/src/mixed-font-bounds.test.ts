import { readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { PdfDocument, cosNumber, dictGet, dictSet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftotextCommand, extractPdfToTextBytes, runPdftotextCli } from "./index.js";

const original = readFileSync(new URL("../../pdf-ast/src/fixtures/pdfjs-bug1539074.1.pdf", import.meta.url));
// Poppler reference: the first six characters use ascent 772; the remaining
// seven use the second font. Its metrics only affect the standalone second line.
for (const [ascent, descent] of [[779, -193], [1779, -193], [779, -1193], [772, -193]]) {
  for (const rotation of [0, 90]) for (const mode of ["-bbox", "-bbox-layout"]) {
    test(`mixed-font bounds: ${ascent}/${descent}, rotation ${rotation}, ${mode}`, async () => {
      const doc = PdfDocument.load(original), page = doc.getPage(0);
      const resources = doc.cos.resolveDict(dictGet(page.pageDict, "Resources"))!;
      const fonts = doc.cos.resolveDict(dictGet(resources, "Font"))!;
      const font = doc.cos.resolveDict(dictGet(fonts, "F52"))!;
      const descriptor = doc.cos.resolveDict(dictGet(font, "FontDescriptor"))!;
      dictSet(descriptor, "Ascent", cosNumber(ascent!));
      dictSet(descriptor, "Descent", cosNumber(descent!));
      dictSet(page.pageDict, "Rotate", cosNumber(rotation));
      const input = doc.save(), args = [mode, "input.pdf", "-"];
      const sync = extractPdfToTextBytes(input, [mode]);
      const asyncResult = await runPdftotextCli(args, new Map([["input.pdf", input]]));
      const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.pdf", input);
      const carrier = createCommandArguments(args), chunks: Uint8Array[] = [];
      const command = await createPdftotextCommand().execute({
        command: "pdftotext", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
        stdin: (async function* () {})(), signal: new AbortController().signal,
        stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
        stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
      });
      for (const result of [sync, asyncResult, command]) assert.equal(result.exitCode, 0);
      const expected = [[72, 69.2625856, 175.328136, 80.7993536],
        [72, 90.447 - ascent! * 0.0119552, 116.114688, 90.447 - descent! * 0.0119552]];
      if (rotation) for (const box of expected) box.splice(0, 4, 841.89 - box[3]!, box[0]!, 841.89 - box[1]!, box[2]!);
      for (const output of [sync.output, asyncResult.output, Buffer.concat(chunks).toString()]) {
        const words = output.split("\n").map(line => line.trim()).filter(line => line.startsWith("<word "));
        assert.equal(words.length, 2);
        for (const [index, word] of words.entries()) {
          assert.ok(word.endsWith(`>${"x".repeat(index ? 6 : 13)}</word>`), word);
          const bounds = word.split('"').filter((_, i) => i % 2 === 1).map(Number);
          bounds.forEach((value, i) => assert.ok(Math.abs(value - expected[index]![i]!) < 0.000001, `${bounds} != ${expected[index]}`));
        }
        if (mode === "-bbox-layout") {
          for (const tag of ["line", "block"]) {
            const boxes = output.split("\n").map(line => line.trim()).filter(line => line.startsWith(`<${tag} `));
            assert.ok(boxes.length > 0);
            const expectedBoxes = tag === "block" && boxes.length === 1
              ? [[Math.min(...expected.map(b => b[0]!)), Math.min(...expected.map(b => b[1]!)),
                Math.max(...expected.map(b => b[2]!)), Math.max(...expected.map(b => b[3]!))]] : expected;
            assert.equal(boxes.length, expectedBoxes.length);
            boxes.forEach((box, index) => {
              const bounds = box.split('"').filter((_, i) => i % 2 === 1).map(Number);
              bounds.forEach((value, i) => assert.ok(Math.abs(value - expectedBoxes[index]![i]!) < 0.000001, box));
            });
          }
        }
      }
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    });
  }
}

for (const flags of [[], ["-raw"], ["-layout"]]) {
  test(`mixed-font text stays intact (${flags.join(" ") || "logical"})`, async () => {
    const sync = extractPdfToTextBytes(original, flags);
    const retained = await runPdftotextCli([...flags, "input.pdf", "-"], new Map([["input.pdf", original]]));
    for (const result of [sync, retained]) {
      assert.equal(result.exitCode, 0);
      assert.equal(result.output.trim(), "xxxxxxxxxxxxx\nxxxxxx");
    }
  });
}
