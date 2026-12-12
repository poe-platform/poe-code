import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

async function fixture(name: string) {
  return new Uint8Array(await readFile(new URL(`./fixtures/odp-object-display/${name}.odp`, import.meta.url)));
}

async function convert(input: Uint8Array, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odp", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.odp"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odp"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odp", "input.pdf"]);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}

// Recorded LibreOffice WASM 24.8.8.0.0, @matbee/libreoffice-converter 2.7.2:
// all five object kinds retain omitted/always/screen and omit none/printer.
// Text-frame default backgrounds differ independently; compare their text here.
for (const route of ["command", "file"] as const) {
  for (const kind of ["rectangle", "ellipse", "line", "frame", "image"])
  for (const display of ["omitted", "always", "none", "screen", "printer"])
  it(`matches recorded ODP ${kind} display=${display} (${route})`, async () => {
    const pdf = await convert(await fixture(`${kind}-${display}`), route);
    const visible = display !== "none" && display !== "printer";
    assert.deepEqual(pdf.extractPages().map(page => [page.width, page.height]), [[720, 540]]);
    assert.deepEqual(pdf.extractText().split("\n").filter(Boolean), kind === "frame"
      ? [...visible ? ["TARGET FRAME"] : [], "CONTROL FRAME"] : ["SLIDE 1 marker"]);
    const drawing = pdf.getPage(0).evaluateDisplayList();
    assert.equal(drawing.images.length, Number(kind === "image" && visible));
    if (kind !== "frame") assert.equal(drawing.paths.length, Number(visible && kind !== "image"));
    if (visible && (kind === "rectangle" || kind === "ellipse"))
      assert.deepEqual(drawing.paths[0]!.fillColor, {r: 1, g: 0, b: 0});
    if (visible && kind === "line") assert.deepEqual(drawing.paths[0]!.strokeColor, {r: 0, g: 0, b: 1});
  });

  it(`preserves mixed siblings, transforms, opacity and empty slides (${route})`, async () => {
    const entries = readZipArchiveEntries(await fixture("image-omitted"));
    const shapes = ["rect", "ellipse", "line", "frame", "image"];
    const displays = ["none", "screen", "printer", "always", "omitted"];
    const object = (kind: string, display: string, row: number) => {
      const visibility = display === "omitted" ? "" : `draw:display="${display}"`;
      const style = `draw:style-name="${row % 2 ? "Opaque" : "Half"}"`;
      const position = `svg:x="${20 + shapes.indexOf(kind) * 130}pt" svg:y="${20 + row * 100}pt" svg:width="100pt" svg:height="70pt"`;
      if (kind === "line") return `<draw:line ${visibility} ${style} svg:x1="280pt" svg:y1="${30 + row * 100}pt" svg:x2="370pt" svg:y2="${60 + row * 100}pt"/>`;
      if (kind === "frame") return `<draw:frame ${visibility} ${style} ${position} draw:transform="rotate(0.1)"><draw:text-box><text:p>Text ${row}</text:p></draw:text-box></draw:frame>`;
      if (kind === "image") return `<draw:frame ${visibility} ${position}><draw:image xlink:href="Pictures/quadrants.png"/></draw:frame>`;
      return `<draw:${kind} ${visibility} ${style} ${position}/>`;
    };
    const deck = (mixed: boolean) => {
      const objects = displays.flatMap((display, row) => shapes.map(kind =>
        mixed || display !== "none" && display !== "printer" ? object(kind, display, row) : "")).join("");
      const hidden = mixed ? shapes.map(kind => object(kind, "none", 0)).join("") : "";
      entries.set("content.xml", new TextEncoder().encode(`
        <office:document-content xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:svg="svg" xmlns:text="text" xmlns:xlink="http://www.w3.org/1999/xlink">
          <office:automatic-styles>
            <style:style style:name="Half" style:family="graphic"><style:graphic-properties draw:fill="solid" draw:fill-color="#ff0000" draw:opacity="25%" draw:stroke="solid" svg:stroke-color="#0000ff" svg:stroke-width="2pt" svg:stroke-opacity="50%"/></style:style>
            <style:style style:name="Opaque" style:family="graphic" style:parent-style-name="Half"><style:graphic-properties draw:opacity="100%" svg:stroke-opacity="100%"/></style:style>
          </office:automatic-styles>
          <office:body><office:presentation>
            <draw:page draw:master-page-name="Default">${objects}</draw:page>
            <draw:page draw:master-page-name="Default">${hidden}</draw:page>
          </office:presentation></office:body>
        </office:document-content>`));
      return createStoredZipArchive(Object.fromEntries(entries));
    };
    const pdf = await convert(deck(true), route), control = await convert(deck(false), route);
    assert.deepEqual(pdf.extractPages().map(page => [page.width, page.height]), [[720, 540], [720, 540]]);
    assert.deepEqual(pdf.extractText().split("\n").filter(Boolean), ["Text 1", "Text 3", "Text 4"]);
    for (let page = 0; page < 2; page++)
      assert.deepEqual(pdf.getPage(page).evaluateDisplayList(), control.getPage(page).evaluateDisplayList());
    const drawing = pdf.getPage(0).evaluateDisplayList();
    assert.equal(drawing.paths.length, 15);
    assert.equal(drawing.images.length, 3);
    assert.deepEqual(drawing.paths.filter(path => path.fillColor).map(path => path.fillAlpha), [1, 1, 1, 1, 1, 1, 0.25, 0.25, 0.25]);
    assert.equal(pdf.getPage(1).evaluateDisplayList().paths.length, 0);
  });
}
