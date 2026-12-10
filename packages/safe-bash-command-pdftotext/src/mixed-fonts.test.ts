import { readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosString, dictSet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftohtmlCommand, runPdftohtmlCli, runPdftohtmlCliSync } from "./index.js";

for (const route of ["retained", "async", "sync"]) for (const mode of ["xml", "positioned", "flowing"]) {
  test(`preserves mixed fonts, sizes, colours, links and cross-page identities (${route}, ${mode})`, async () => {
    const doc = PdfDocument.create(), first = doc.addPage([200, 200]), second = doc.addPage([200, 200]);
    first.drawText("AB", { x: 10, y: 100, size: 12, font: "Courier-Bold" });
    first.drawText("CD", { x: 24.4, y: 100, size: 12, font: "Courier" });
    first.drawText("EF", { x: 38.8, y: 100, size: 10, font: "Courier" });
    first.drawText("GH", { x: 50.8, y: 100, size: 10, font: "Courier", color: { r: 1, g: 0, b: 0 } });
    first.drawText("A ", { x: 10, y: 80, size: 12, font: "Courier-Bold" });
    first.drawText(" B", { x: 24.4, y: 80, size: 12, font: "Courier" });
    second.drawText("Again", { x: 10, y: 100, size: 12, font: "Courier" });
    dictSet(first.dict, "Annots", cosArray([cosDict({ Type: cosName("Annot"), Subtype: cosName("Link"),
      Rect: cosArray([8, 90, 80, 120].map(value => cosNumber(value))), Dest: cosArray([second.ref, cosName("Fit")]) })]));
    dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "Outlines", cosDict({ First: cosDict({
      Title: cosString("Destination"), Dest: cosArray([second.ref, cosName("Fit")]) }) }));
    const args = [...(mode === "xml" ? ["-xml"] : mode === "positioned" ? ["-s", "-noframes"] : []), "-zoom", "1", "-i", "/input.pdf", "-"];
    const input = doc.save(); let output = "";
    if (route === "retained") {
      const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.pdf", input);
      const carrier = createCommandArguments(args);
      const result = await createPdftohtmlCommand().execute({ command: "pdftohtml", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
        stdin: (async function* () {})(), signal: new AbortController().signal,
        stdout: { async write(bytes: Uint8Array) { output += new TextDecoder().decode(bytes); } }, stderr: { async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); } } });
      assert.equal(result.exitCode, 0); assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    } else {
      const files = new Map([["/input.pdf", input]]);
      const result = route === "async" ? await runPdftohtmlCli(args, files) : runPdftohtmlCliSync(args, files);
      assert.equal(result.exitCode, 0); assert.equal(result.stderr, ""); output = result.stdout;
    }
    assert.ok(output.includes('<a href="#page2"><b>AB</b></a>'), output);
    for (const text of ["CD", "EF", "GH"]) assert.ok(output.includes(`<a href="#page2">${text}</a>`), output);
    if (mode === "xml") {
      assert.ok(output.includes('<fontspec id="1" size="12" family="Courier" color="#000000"/>'), output);
      assert.ok(output.includes('<fontspec id="2" size="10" family="Courier" color="#000000"/>'), output);
      assert.ok(output.includes('<fontspec id="3" size="10" family="Courier" color="#ff0000"/>'), output);
      assert.equal(output.split('<fontspec ').length, 5);
      assert.ok(output.includes('font="1">Again</text>'), output);
      assert.ok(output.includes('<item page="2">Destination</item>'), output);
      assert.ok(output.includes('left="24" width="14"'), output);
    } else {
      assert.ok(output.includes('<li><a href="#2">Destination</a>'), output);
      if (mode === "positioned") {
        assert.ok(output.includes('.ft01{font-size:12px;font-family:"Courier";color:#000000;}'), output);
        assert.ok(output.includes('.ft02{font-size:10px;font-family:"Courier";color:#000000;}'), output);
        assert.ok(output.includes('.ft03{font-size:10px;font-family:"Courier";color:#ff0000;}'), output);
        assert.ok(output.includes('left:24px;'), output);
      } else {
        assert.ok(output.includes('<b>A </b>&#160;B<br/>'), output);
        assert.ok(output.includes('</a><a href="#page2">CD</a><a href="#page2">EF</a><a href="#page2">GH</a><br/>'), output);
      }
    }
  });
}
