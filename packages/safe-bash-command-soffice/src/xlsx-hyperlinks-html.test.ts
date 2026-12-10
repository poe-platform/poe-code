import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli } from "./index.js";
import { xlsxMetadata } from "./xlsx-parts.js";

for (const route of ["command", "buffered"]) it(`preserves explicit XLSX HTML links (${route})`, async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("Must not fetch link targets"); });
  for (const target of ["http://poi.apache.org/", "https://example.test/a", "https://example.test/?a=&quot;x&quot;&amp;b=&lt;y&gt;"]) {
    const parts: Record<string, string> = {
      ...xlsxMetadata("Sheet1"),
      "xl/worksheets/sheet1.xml": `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Simple Spreadsheet</t></is></c><c r="D1" t="inlineStr"><is><t>Has Links</t></is></c></row><row r="3"><c r="A3" t="inlineStr"><is><t>Label is Foo</t></is></c></row><row r="4"><c r="A4" t="inlineStr"><is><t>http://poi.apache.org/</t></is></c></row><row r="5"><c r="A5" t="inlineStr"><is><t>Foo &amp; &lt;bar&gt;</t></is></c></row></sheetData><hyperlinks><hyperlink ref="A5" r:id="link"/></hyperlinks></worksheet>`,
      "xl/worksheets/_rels/sheet1.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="link" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${target}" TargetMode="External"/></Relationships>`,
    };
    // Retain the two empty sheets from the reported workbook.
    parts["xl/workbook.xml"] = parts["xl/workbook.xml"]!.replace("</sheets>", '<sheet xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" name="Sheet2" sheetId="2" r:id="second"/><sheet xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" name="Sheet3" sheetId="3" r:id="third"/></sheets>');
    parts["xl/_rels/workbook.xml.rels"] = parts["xl/_rels/workbook.xml.rels"]!.replace("</Relationships>", '<Relationship Id="second" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="third" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet3.xml"/></Relationships>');
    const source = createStoredZipArchive({
      ...Object.fromEntries(Object.entries(parts).map(([path, xml]) => [path, new TextEncoder().encode(xml)])),
      ...Object.fromEntries([2, 3].map(n => [`xl/worksheets/sheet${n}.xml`, new TextEncoder().encode('<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData/></worksheet>')]))
    });
    const files = new Map([["/input.xlsx", source]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.xlsx", source);
    const args = ["--headless", "--convert-to", "html", "/input.xlsx"];
    let stderr = "";
    const result = route === "buffered" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const html = new TextDecoder().decode(route === "buffered" ? files.get("/input.html")! : await readFuseFile(fs, "/input.html"));
    assert.ok(html.includes(`<td><a href="${target}">Foo &amp; &lt;bar&gt;</a></td>`), html);
    assert.ok(html.includes('<td>http://poi.apache.org/</td>'));
    assert.ok(html.includes('<tr><td></td></tr>'));
    assert.equal(html.split('<a ').length - 1, 4);
    for (const n of [1, 2, 3]) {
      assert.ok(html.includes(`href="#sheet-${n}"`));
      assert.ok(html.includes(`<h1 id="sheet-${n}">Sheet ${n}: <em>Sheet${n}</em></h1>`));
    }
  }
  assert.equal(fetch.mock.callCount(), 0);
});
