import { readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosString, dictSet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftohtmlCommand, runPdftohtmlCli, runPdftohtmlCliSync } from "./index.js";

for (const route of ["retained", "async", "sync"]) for (const mode of ["xml", "positioned", "flowing"]) {
  test(`keeps glyph link boundaries despite tiny annotation overlaps (${route}, ${mode})`, async () => {
    const doc = PdfDocument.create(), page = doc.addPage([300, 200]);
    // One same-font word contains plain text and two adjacent, distinct links.
    page.drawText("plainHEREOTHERtail", { x: 10, y: 100, size: 10, font: "Courier" });
    // Literal spaces must also stay outside the link, without changing line spacing.
    page.drawText("plain HERE tail", { x: 10, y: 80, size: 10, font: "Courier" });
    const annotation = (uri: string, rect: number[]) => cosDict({ Type: cosName("Annot"), Subtype: cosName("Link"),
      Rect: cosArray(rect.map(value => cosNumber(value))), A: cosDict({ S: cosName("URI"), URI: cosString(uri) }) });
    dictSet(page.dict, "Annots", cosArray([
      annotation("https://first.test/?a=1&b=2", [39.9, 95, 64.1, 115]),
      annotation("https://second.test/", [63.9, 95, 94.1, 115]),
      annotation("https://first.test/?a=1&b=2", [45.9, 75, 70.1, 95])
    ]));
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
    const first = '<a href="https://first.test/?a=1&amp;b=2">HERE</a>';
    const second = '<a href="https://second.test/">OTHER</a>';
    assert.equal(output.split(first).length, 3, output);
    assert.equal(output.split(second).length, 2, output);
    assert.equal(output.split('<a href=').length, 4, output);
    if (mode === "flowing") {
      assert.ok(output.includes(`plain${first}${second}tail<br/>`), output);
      assert.ok(output.includes(`plain ${first} tail<br/>`), output);
    } else if (mode === "xml") {
      assert.ok(output.includes(`left="40" width="24" height="8" font="0">${first}</text>`), output);
      assert.ok(output.includes(`left="64" width="30" height="8" font="0">${second}</text>`), output);
    } else {
      assert.ok(output.includes(`left:40px;white-space:pre;margin:0;" class="ft00">${first}</p>`), output);
      assert.ok(output.includes(`left:64px;white-space:pre;margin:0;" class="ft00">${second}</p>`), output);
    }
  });
}
