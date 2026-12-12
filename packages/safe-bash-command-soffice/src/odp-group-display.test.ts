import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

async function fixture(name: string) {
  return new Uint8Array(await readFile(new URL(`./fixtures/odp-group-display/${name}.odp`, import.meta.url)));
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
// groups retain omitted/always/screen and omit none/printer, even with always children.
// Text-frame default backgrounds differ independently; compare their text here.
for (const route of ["command", "file"] as const) {
  for (const kind of ["rectangle", "frame", "image"])
  for (const display of ["omitted", "always", "none", "screen", "printer", "nested-none"])
  it(`matches recorded ODP ${kind} group display=${display} (${route})`, async () => {
    const pdf = await convert(await fixture(`${kind}-${display}`), route);
    const visible = display !== "none" && display !== "printer" && display !== "nested-none";
    assert.deepEqual(pdf.extractPages().map(page => [page.width, page.height]), [[720, 540]]);
    assert.deepEqual(pdf.extractText().split("\n").filter(Boolean), kind === "frame"
      ? [...visible ? ["TARGET FRAME"] : [], "CONTROL FRAME"] : ["SLIDE 1 marker"]);
    const drawing = pdf.getPage(0).evaluateDisplayList();
    assert.equal(drawing.images.length, Number(kind === "image" && visible));
    if (kind !== "frame") assert.equal(drawing.paths.length, Number(visible && kind !== "image"));
    if (visible && kind === "rectangle")
      assert.deepEqual(drawing.paths[0]!.fillColor, {r: 1, g: 0, b: 0});
  });

  it(`preserves nested siblings, individual visibility, resources and empty pages (${route})`, async () => {
    const entries = readZipArchiveEntries(await fixture("image-omitted"));
    const frame = (text: string, display = "always") => `<draw:frame draw:display="${display}" draw:style-name="Neutral" svg:x="20pt" svg:y="${20 + Math.max(0, ["Before", "Inside before", "Nested visible", "Inside after", "After"].indexOf(text)) * 60}pt" svg:width="300pt" svg:height="50pt"><draw:text-box><text:p>${text}</text:p></draw:text-box></draw:frame>`;
    const image = `<draw:frame draw:display="always" svg:x="20pt" svg:y="350pt" svg:width="100pt" svg:height="50pt"><draw:image xlink:href="Pictures/quadrants.png"/></draw:frame>`;
    const rectangle = `<draw:rect draw:display="always" draw:style-name="Red" svg:x="150pt" svg:y="350pt" svg:width="100pt" svg:height="50pt"/>`;
    const hidden = `<draw:g draw:display="none"><draw:g draw:display="always">${frame("Hidden nested")}${image}${rectangle}</draw:g></draw:g>`;
    const deck = (mixed: boolean) => {
      entries.set("content.xml", new TextEncoder().encode(`
        <office:document-content xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:svg="svg" xmlns:text="text" xmlns:xlink="http://www.w3.org/1999/xlink">
          <office:automatic-styles>
            <style:style style:name="Neutral" style:family="graphic"><style:graphic-properties draw:fill="none" draw:stroke="none"/></style:style>
            <style:style style:name="Red" style:family="graphic"><style:graphic-properties draw:fill="solid" draw:fill-color="#ff0000" draw:stroke="none"/></style:style>
          </office:automatic-styles>
          <office:body><office:presentation>
            <draw:page draw:master-page-name="Default">
              ${frame("Before")}
              <draw:g draw:display="screen">
                ${frame("Inside before")}
                ${mixed ? hidden + frame("Hidden child", "none") + frame("Printer child", "printer") : ""}
                <draw:g draw:display="always"><draw:g/>${frame("Nested visible")}${image}${rectangle}</draw:g>
                ${mixed ? `<draw:g draw:display="printer">${frame("Hidden printer")}${image}${rectangle}</draw:g>` : ""}
                ${frame("Inside after")}
              </draw:g>
              ${frame("After")}
            </draw:page>
            <draw:page draw:master-page-name="Default">${mixed ? hidden : ""}</draw:page>
          </office:presentation></office:body>
        </office:document-content>`));
      return createStoredZipArchive(Object.fromEntries(entries));
    };
    const pdf = await convert(deck(true), route), control = await convert(deck(false), route);
    assert.deepEqual(pdf.extractPages().map(page => [page.width, page.height]), [[720, 540], [720, 540]]);
    assert.deepEqual(pdf.extractText().split("\n").filter(Boolean), ["Before", "Inside before", "Nested visible", "Inside after", "After"]);
    for (let page = 0; page < 2; page++)
      assert.deepEqual(pdf.getPage(page).evaluateDisplayList(), control.getPage(page).evaluateDisplayList());
    assert.equal(pdf.getPage(0).evaluateDisplayList().images.length, 1);
    assert.equal(pdf.getPage(0).evaluateDisplayList().paths.length, 1);
    assert.equal(pdf.getPage(1).evaluateDisplayList().images.length, 0);
    assert.equal(pdf.getPage(1).evaluateDisplayList().paths.length, 0);
  });
}
