import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosString, dictSet, type PdfRect } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftotextCommand, extractPdfToTextBytes, runPdftotextCli } from "./index.js";

// Poppler TextOutputDev.cc (2026-12-16): dump appends bracketed URIs per
// annotation boundary, after words in raw mode and after lines otherwise.
for (const route of ["sync", "async", "retained"]) for (const mode of [[], ["-raw"], ["-layout"]]) {
  test(`inline URLs preserve separate links and literal URL text (${route}, ${mode})`, async () => {
    const doc = PdfDocument.create(), page = doc.addPage([300, 200]);
    const uri = "https://example.test/";
    page.drawText("first link tail", { x: 10, y: 160, size: 10, font: "Courier" });
    page.drawText("second link", { x: 10, y: 145, size: 10, font: "Courier" });
    page.drawText(uri, { x: 10, y: 130, size: 10, font: "Courier" });
    const link = (rect: number[], target = uri) => cosDict({ Subtype: cosName("Link"), Rect: cosArray(rect.map(value => cosNumber(value))), A: cosDict({ S: cosName("URI"), URI: cosString(target) }) });
    dictSet(page.dict, "Annots", cosArray([link([9, 158, 71, 169]), link([9, 143, 77, 154]), link([200, 20, 250, 30], "https://unlinked.test/")]));
    const input = doc.save();
    for (const urls of [false, true]) {
      const args = [...mode, ...(urls ? ["-urls"] : []), "/input.pdf", "-"];
      const lines = [urls && mode.includes("-raw") ? `first link [${uri}] tail` : `first link tail${urls ? ` [${uri}]` : ""}`, `second link${urls ? ` [${uri}]` : ""}`, uri];
      const expected = lines.join("\n") + (mode.includes("-raw") ? "" : mode.includes("-layout") ? "\n" : "\n\n") + "\f";
      let output = "";
      if (route === "retained") {
        const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.pdf", input);
        const carrier = createCommandArguments(args);
        const result = await createPdftotextCommand().execute({ command: "pdftotext", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
          stdin: (async function* () {})(), signal: new AbortController().signal,
          stdout: { async write(bytes: Uint8Array) { output += new TextDecoder().decode(bytes); } }, stderr: { async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); } } });
        assert.equal(result.exitCode, 0); assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
      } else {
        const result = route === "sync" ? extractPdfToTextBytes(input, args) : await runPdftotextCli(args, new Map([["/input.pdf", input]]));
        assert.equal(result.exitCode, 0); assert.equal(result.stderr, ""); output = result.output;
      }
      assert.equal(output, expected);
    }
  });
}

for (const mode of [[], ["-raw"], ["-layout"]]) for (const rotation of [0, 90, 180, 270] as const) {
  test(`inline URL geometry follows rotation and cropping (${mode}, ${rotation})`, async () => {
    const doc = PdfDocument.create(), page = doc.addPage([200, 200]);
    page.drawText("", { x: 0, y: 0, size: 10, font: "Courier" });
    const matrix = rotation === 90 ? "0 1 -1 0 200 0" : rotation === 180 ? "-1 0 0 -1 200 200" : rotation === 270 ? "0 -1 1 0 0 200" : "1 0 0 1 0 0";
    page.setRawContentStream(`q ${matrix} cm BT /F1 10 Tf 10 160 Td (linked) Tj ET BT /F1 10 Tf 10 140 Td (outside) Tj ET Q`);
    page.setRotation(rotation);
    const rect: PdfRect = rotation === 90 ? [31, 9, 42, 47] : rotation === 180 ? [153, 31, 191, 42] : rotation === 270 ? [158, 153, 169, 191] : [9, 158, 47, 169];
    page.addLinkAnnotation({ rect, uri: "https://example.test/" });
    const input = doc.save(), args = [...mode, "-urls", "-x", "0", "-y", "25", "-W", "100", "-H", "25", "-enc", "UTF-16", "-eol", "dos", "-", "/output.txt"];
    const expected = "linked [https://example.test/]" + (mode.includes("-raw") ? "" : mode.includes("-layout") ? "\r\n" : "\r\n\r\n") + "\f";
    const buffered = extractPdfToTextBytes(input, args);
    assert.equal(buffered.exitCode, 0); assert.equal(buffered.stderr, ""); assert.equal(buffered.output, expected);
    const fs = createMemoryFuseFileSystem(), carrier = createCommandArguments(args);
    const result = await createPdftotextCommand().execute({ command: "pdftotext", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
      stdin: (async function* () { yield input; })(), signal: new AbortController().signal,
      stdout: { async write() { assert.fail("named output wrote to stdout"); } }, stderr: { async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); } } });
    assert.equal(result.exitCode, 0);
    assert.equal(new TextDecoder("utf-16be").decode(await readFuseFile(fs, "/output.txt")), expected);
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  });
}
