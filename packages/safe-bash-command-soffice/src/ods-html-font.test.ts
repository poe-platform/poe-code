import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { parse, serializeOuter, type DefaultTreeAdapterMap } from "parse5";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

type Node = DefaultTreeAdapterMap["node"];
function cells(node: Node): DefaultTreeAdapterMap["element"][] {
  return [...("tagName" in node && node.tagName === "td" ? [node] : []), ...("childNodes" in node ? node.childNodes.flatMap(cells) : [])];
}

// LibreOffice/core (MPL-2.0), chart2/qa/extras/chart2dump/data/
// percent_stacked_line_chart_lines_and_points.ods at 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573.
// Controls remove the chart frame and fix row 3 at 40pt. Only A3's font family
// (Arial -> Times New Roman) or size (10pt -> 20pt) differs from the base.
it("preserves ODS cell font controls with command and async SDK parity", async () => {
  const outputs: string[][] = [];
  for (const variant of ["base", "family", "size"]) {
    const source = new Uint8Array(readFileSync(new URL(`./fixtures/ods-font-${variant}.ods`, import.meta.url)));
    const files = new Map([["/input.ods", source]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.ods", source);
    const args = ["--headless", "--convert-to", "html", "--outdir", "/out", "/input.ods"];
    const sdk = await runSofficeCli(args, files);
    assert.equal(sdk.exitCode, 0, sdk.stderr);
    const streams = { stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); } } };
    const command = await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...streams });
    assert.equal(command.exitCode, 0);
    const output = files.get("/out/input.html")!;
    assert.deepEqual(await readFuseFile(fs, "/out/input.html"), output);
    assert.equal((await runSofficeFileCli(args, { filesystem:fs, ...streams })).exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/out/input.html"), output);
    assert.deepEqual(await readFuseFile(fs, "/input.ods"), source);
    assert.deepEqual(files.get("/input.ods"), source);
    const rendered = cells(parse(new TextDecoder().decode(output)));
    const target = rendered.find(cell => serializeOuter(cell).includes(">Inkjet<"))!;
    assert.ok(target, "A3 contains Inkjet");
    const css = target.attrs.find(attr => attr.name === "style")?.value.split(";");
    assert.ok(css?.includes(`font-family:"${variant === "family" ? "Times New Roman" : "Arial"}"`));
    assert.ok(css?.includes(`font-size:${variant === "size" ? 20 : 10}pt`));
    outputs.push(rendered.filter(cell => cell !== target).map(cell => serializeOuter(cell)));
    const saved = new TextEncoder().encode("existing destination");
    files.set("/out/input.html", saved);
    assert.notEqual(runSofficeCliSync(args, files).exitCode, 0);
    assert.deepEqual(files.get("/out/input.html"), saved);
    await writeFuseFile(fs, "/out/input.html", saved);
    await assert.rejects(runSofficeFileCli(args, { filesystem:fs, limits: { maxOutputBytes: 100 }, ...streams }), /limit/i);
    assert.deepEqual(await readFuseFile(fs, "/out/input.html"), saved);
  }
  assert.deepEqual(outputs[1], outputs[0], "changing A3's family leaves other cells unchanged");
  assert.deepEqual(outputs[2], outputs[0], "changing A3's size leaves other cells unchanged");
});

it("preserves default, inherited and reset ODS fonts and escapes family names", async () => {
  const namespaces = `xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"
    xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0"
    xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"`;
  const source = createStoredZipArchive(Object.fromEntries(Object.entries({
    "styles.xml": `<office:document-styles ${namespaces}><office:styles>
      <style:default-style style:family="table-cell"><style:text-properties fo:font-family="Arial" fo:font-size="10pt"/></style:default-style>
      <style:style style:name="parent" style:family="table-cell"><style:text-properties fo:font-family="A &amp; &quot;B&quot; &apos;C&apos; \\ D&#10;E&quot;;color:red;&lt;/td&gt;" fo:font-size="20pt" fo:font-weight="bold" fo:font-style="italic" style:text-underline-style="solid"/></style:style>
    </office:styles></office:document-styles>`,
    "content.xml": `<office:document-content ${namespaces}><office:automatic-styles>
      <style:style style:name="child" style:family="table-cell" style:parent-style-name="parent"/>
      <style:style style:name="reset" style:family="table-cell" style:parent-style-name="parent"><style:text-properties fo:font-family="Arial" fo:font-size="10pt"/></style:style>
    </office:automatic-styles><office:body><office:spreadsheet><table:table table:name="Fonts"><table:table-row>
      ${["", "parent", "child", "reset"].map(style => `<table:table-cell${style ? ` table:style-name="${style}"` : ""} office:value-type="string"><text:p>Text &amp; &lt;markup&gt;</text:p></table:table-cell>`).join("")}
    </table:table-row></table:table></office:spreadsheet></office:body></office:document-content>`
  }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
  const files = new Map([["/input.ods", source]]);
  const result = await runSofficeCli(["--convert-to", "html", "/input.ods"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const rendered = cells(parse(new TextDecoder().decode(files.get("/input.html"))));
  assert.equal(rendered.length, 4);
  const family = String.raw`A & \"B\" 'C' \\ D\a E\";color:red;</td>`;
  assert.deepEqual(rendered.map(cell => cell.attrs.find(attr => attr.name === "style")?.value),
    ["Arial", family, family, "Arial"].map((name, index) => `font-family:"${name}";font-size:${index === 1 || index === 2 ? 20 : 10}pt`));
  for (const cell of rendered.slice(1)) assert.ok(serializeOuter(cell).includes("<b><i><u>Text &amp; &lt;markup&gt;</u></i></b>"));
});

it("uses ten points for implicit ODS fonts, including repeated blank rows", async () => {
  const outputs: Uint8Array[] = [];
  for (const size of [undefined, 10, 20]) {
    const ns = `xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"`;
    const source = createStoredZipArchive(Object.fromEntries(Object.entries({
      "styles.xml": `<office:document-styles ${ns}><office:styles>
        <style:default-style style:family="table-cell"><style:text-properties fo:font-family="Liberation Sans"${size === undefined ? "" : ` fo:font-size="${size}pt"`}/></style:default-style>
        <style:style style:name="parent" style:family="table-cell"><style:text-properties fo:font-size="24pt" fo:font-weight="bold"/></style:style>
        <style:style style:name="child" style:family="table-cell" style:parent-style-name="parent"/>
      </office:styles></office:document-styles>`,
      "content.xml": `<office:document-content ${ns}><office:body><office:spreadsheet><table:table table:name="Fonts">
        <table:table-row><table:table-cell office:value-type="float" office:value="1"><text:p>1</text:p></table:table-cell></table:table-row>
        <table:table-row table:number-rows-repeated="6"><table:table-cell/></table:table-row>
        <table:table-row><table:table-cell table:style-name="child" office:value-type="string"><text:p>Inherited</text:p></table:table-cell></table:table-row>
      </table:table></office:spreadsheet></office:body></office:document-content>`
    }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
    const args = ["--convert-to", "html", "/input.ods"];
    const files = new Map([["/input.ods", source]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.ods", source);
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    const output = files.get("/input.html")!;
    const streams = { stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); } } };
    const command = await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...streams });
    assert.equal(command.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), output);
    assert.equal((await runSofficeFileCli(args, { filesystem:fs, ...streams })).exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), output);
    const rendered = cells(parse(new TextDecoder().decode(output)));
    assert.equal(rendered.length, 8);
    for (const [index, cell] of rendered.slice(0, 7).entries()) {
      assert.ok(cell.attrs.find(attr => attr.name === "style")?.value.split(";").includes(`font-size:${index === 0 ? size ?? 10 : 10}pt`));
    }
    assert.ok(serializeOuter(rendered[0]!).includes("text-align:right"));
    for (const cell of rendered.slice(1, 7)) assert.equal(cell.childNodes.length, 0);
    assert.ok(serializeOuter(rendered[7]!).includes("font-size:24pt"));
    assert.ok(serializeOuter(rendered[7]!).includes("<b>Inherited</b>"));
    outputs.push(output);
  }
  assert.deepEqual(outputs[0], outputs[1]);
  assert.notDeepEqual(outputs[1], outputs[2]);
});
