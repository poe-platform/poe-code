import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PdfDocument, cosArray, cosDict, cosNumber, cosRef, dictGet, dictSet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftohtmlCommand, runPdftohtmlCli, runPdftohtmlCliSync } from "./index.js";

const original = readFileSync(new URL("../../pdf-ast/src/fixtures/qpdf-nontrivial-crypt-filter-decrypted.pdf", import.meta.url));

// Poppler 26.08 nominal sizes at default zoom 1.5. AP BBox is 130 × 135.
for (const [control, width, height, size] of [
  ["original", 0, 0, 20], ["explicit-font", 0, 0, 20],
  ["isotropic", 130, 135, 18], ["wide", 260, 135, 18], ["tall", 130, 270, 36],
] as const) for (const xml of [false, true]) {
  test(`appearance ${control} uses vertical font size in ${xml ? "XML" : "HTML"} on every route`, async () => {
    const doc = PdfDocument.load(original);
    if (control !== "original") {
      const appearance = doc.cos.resolve(cosRef(20));
      if (appearance?.kind !== "stream") throw new Error("Missing appearance");
      const resources = doc.cos.resolveDict(dictGet(appearance.dict, "Resources"))!;
      dictSet(resources, "Font", cosDict({ F1: cosRef(15) }));
    }
    if (width) {
      const annotations = doc.cos.resolve(dictGet(doc.getPage(0).pageDict, "Annots"));
      if (annotations?.kind !== "array") throw new Error("Missing annotations");
      const annotation = doc.cos.resolveDict(annotations.items[0])!;
      dictSet(annotation, "Rect", cosArray([72, 400, 72 + width, 400 + height].map(value => cosNumber(value))));
    }
    const input = control === "original" ? original : doc.save(), before = input.slice();
    const output = xml ? "output.xml" : "output.html";
    const args = [...(xml ? ["-xml"] : ["-c", "-noframes"]), "-i", "input.pdf", output];
    let expected: Uint8Array | undefined;
    for (const route of ["command", "async", "sync"]) {
      const files = new Map([["input.pdf", input]]);
      let bytes: Uint8Array;
      if (route === "command") {
        const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.pdf", input);
        const carrier = createCommandArguments(args);
        const result = await createPdftohtmlCommand().execute({ command: "pdftohtml", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
          stdin: (async function* () {})(), signal: new AbortController().signal,
          stdout: { async write() {} }, stderr: { async write(value) { assert.fail(new TextDecoder().decode(value)); } } });
        assert.equal(result.exitCode, 0);
        bytes = await readFuseFile(fs, "/" + output);
        assert.equal(Buffer.compare(await readFuseFile(fs, "/input.pdf"), before), 0);
        assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
      } else {
        const result = await (route === "async" ? runPdftohtmlCli : runPdftohtmlCliSync)(args, files);
        assert.equal(result.exitCode, 0); assert.equal(result.stderr, "");
        bytes = files.get(output)!;
      }
      const text = new TextDecoder().decode(bytes);
      const attachment = text.split("\n").find(line => line.includes(">Click for attachment2</"))!;
      const font = attachment.split(xml ? 'font="' : 'class="')[1]!.split('"')[0];
      assert.ok(text.includes(xml ? `<fontspec id="${font}" size="${size}"` : `.${font}{font-size:${size}px`), text);
      assert.ok(text.includes(xml ? 'size="36"' : 'font-size:36px'), text);
      assert.ok(text.includes("Potato"), text);
      assert.ok(text.includes("Click for attachment2"), text);
      if (expected) assert.deepEqual(bytes, expected, route);
      expected = bytes;
      assert.deepEqual(input, before);
    }
  });
}
