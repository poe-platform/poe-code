import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";

for (const horizontal of [false, true]) for (const vertical of [false, true]) for (const route of ["bytes", "command"]) {
  it(`exports conditional alignment and fill (horizontal=${horizontal}, vertical=${vertical}, ${route})`, async () => {
    const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:calcext="urn:org:documentfoundation:names:experimental:calc:xmlns:calcext:1.0"';
    const input = createStoredZipArchive(Object.fromEntries(Object.entries({
      mimetype: "application/vnd.oasis.opendocument.spreadsheet",
      "styles.xml": `<office:document-styles ${ns}><office:styles><style:style style:name="Highlight" style:family="table-cell">
        <style:table-cell-properties fo:background-color="#00ff00"${vertical ? ' style:vertical-align="middle"' : ""}/>
        ${horizontal ? '<style:paragraph-properties fo:text-align="center"/>' : ""}
        </style:style></office:styles></office:document-styles>`,
      "content.xml": `<office:document-content ${ns}><office:body><office:spreadsheet><table:table table:name="Probe">
        <table:table-row><table:table-cell office:value-type="float" office:value="1"><text:p>1</text:p></table:table-cell></table:table-row>
        <calcext:conditional-formats><calcext:conditional-format calcext:target-range-address="Probe.A1">
        <calcext:condition calcext:value="formula-is([.A1]&gt;0)" calcext:apply-style-name="Highlight" calcext:base-cell-address="Probe.A1"/>
        </calcext:conditional-format></calcext:conditional-formats></table:table></office:spreadsheet></office:body></office:document-content>`
    }).map(([name, value]) => [name, new TextEncoder().encode(value)])));
    const original = input.slice(), files = new Map([["/input.ods", input]]), filesystem = createMemoryFuseFileSystem();
    await writeFuseFile(filesystem, "/input.ods", input);
    let stderr = "";
    const args = ["--headless", "--convert-to", "xlsx", "--outdir", "/out", "/input.ods"];
    const result = route === "bytes" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs:filesystem, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(route === "bytes" ? files.get("/input.ods") : await readFuseFile(filesystem, "/input.ods"), original);
    const output = route === "bytes" ? files.get("/out/input.xlsx")! : await readFuseFile(filesystem, "/out/input.xlsx");
    const entries = readZipArchiveEntries(output), decode = (name: string) => new TextDecoder().decode(entries.get(name)!);
    const styles = decode("xl/styles.xml"), dxf = styles.slice(styles.indexOf("<dxf>"), styles.indexOf("</dxf>"));
    assert.ok(dxf.includes('rgb="FF00FF00"'));
    assert.equal(dxf.includes('horizontal='), horizontal);
    if (horizontal) assert.ok(dxf.includes('horizontal="center"'));
    assert.equal(dxf.includes('vertical='), vertical);
    if (vertical) assert.ok(dxf.includes('vertical="center"'));
    assert.equal(dxf.includes("<alignment"), horizontal || vertical);
    const sheet = decode("xl/worksheets/sheet1.xml");
    assert.ok(sheet.includes('sqref="A1"'));
    assert.ok(sheet.includes('type="expression" dxfId="0"'));
    assert.ok(sheet.includes("<formula>A1&gt;0</formula>"));
  });
}
