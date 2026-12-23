import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import controls from "./fixtures/docx-link-bounds/context-controls.json" with {type: "json"};
import reference from "./fixtures/docx-link-bounds/reference.json" with {type: "json"};

// Recorded Matbee 2.7.2 / LibreOffice WASM 24.8.8.0.0 link selection
// rectangles, in PDF coordinates. Selection bounds are independent of paint.
// Endnote painter geometry with default navy/single links is a host control,
// not a reference parity claim. The synchronous reader rejects hyperlink notes.
for (const expected of [...reference.map(row => ({...row, routes: [false, true]})), ...controls.map(row => ({...row, routes: [false]}))]) for (const sync of expected.routes)
it(`preserves recorded DOCX link selection bounds (${expected.id}, sync ${sync})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-link-bounds/${expected.id}.docx`, import.meta.url)));
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const result = sync ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(sync ? files.get("/input.docx") : await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(sync ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const display = pdf.getPage(0).evaluateDisplayList();
    assert.equal(display.glyphs.map(g => g.unicode).join(""), expected.text);
    const links = display.annotations.filter(link => link.uri && !link.uri.startsWith("#")).sort((a, b) => a.rect[0] - b.rect[0]);
    assert.deepEqual(links.map(a => a.uri), expected.links.map(a => a.uri));
    for (const [index, link] of links.entries()) for (const [edge, value] of link.rect.entries())
      assert.ok(Math.abs(value - expected.links[index]!.rect[edge]!) < 0.001,
        `link ${index}, edge ${edge}: ${value} vs ${expected.links[index]!.rect[edge]}`);
  } finally {await fs.destroy();}
});
