import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
// LibreOffice sc/qa/unit/uicalc/data/tdf124816.xlsx at 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573.
// The plain control removes only bold and explicit RGB nodes from the font definitions.
import { it } from "node:test";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

for (const route of ["command", "async", "sync"]) it(`preserves XLSX HTML font color and bold (${route})`, async () => {
  const outputs: string[] = [];
  for (const name of ["font-emphasis", "font-emphasis-plain"]) {
    const source = new Uint8Array(readFileSync(new URL(`./fixtures/${name}.xlsx`, import.meta.url)));
    const files = new Map([["/input.xlsx", source]]), fs = new MemoryFileSystem();
    await fs.writeFile("/input.xlsx", source);
    const args = ["--headless", "--convert-to", "html", "/input.xlsx"];
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const html = new TextDecoder().decode(route === "command" ? await fs.readFile("/input.html") : files.get("/input.html")).replaceAll(";text-align:right", "");
    outputs.push(html);
    if (name === "font-emphasis") {
      assert.equal(html.split('<td style="font-weight:bold;color:#FF0000;font-size:11pt;font-family:&quot;Calibri&quot;">3</td>').length - 1, 2, html);
      assert.ok(html.includes('<td style="color:#FF0000;font-size:11pt;font-family:&quot;Calibri&quot;">Red number is supposed to be 3, not 0.</td>'), html);
    } else {
      assert.ok(!html.includes("font-weight:bold"));
      assert.ok(!html.includes("#FF0000"));
    }
    assert.ok(html.includes("<td style=\"color:#000000;font-size:11pt;font-family:&quot;Calibri&quot;\">1</td>"));
    for (const n of [1, 2, 3]) assert.ok(html.includes(`href="#sheet-${n}"`));
    assert.deepEqual(files.get("/input.xlsx"), source);
  }
  assert.notEqual(outputs[0], outputs[1]);
  assert.equal(outputs[0]!.replaceAll("font-weight:bold;color:#FF0000;", "").replaceAll("color:#FF0000;", ""), outputs[1]);
});

it("resolves inherited font and fill IDs, explicit bold resets and implicit cell coordinates without whole-file I/O", async () => {
  const source = createStoredZipArchive(Object.fromEntries(Object.entries({
    "xl/styles.xml": '<styleSheet><cellXfs><xf fontId="0" fillId="0"/><xf xfId="0"/><xf fontId="2" fillId="0"/></cellXfs><cellStyleXfs><xf fontId="1" fillId="1"/></cellStyleXfs><fills><fill/><fill><patternFill patternType="solid"><fgColor rgb="FF000000"/></patternFill></fill></fills><fonts><font/><font><b/><color rgb="FFFF0000"/></font><font><b val="0"/><color rgb="FF00AA00"/></font></fonts></styleSheet>',
    "xl/worksheets/sheet1.xml": '<worksheet><sheetData><row r="3"><c s="1" t="inlineStr"><is><t>bold &amp; red</t></is></c><c s="2" t="inlineStr"><is><t>green</t></is></c><c t="inlineStr"><is><t>ordinary</t></is></c></row></sheetData><hyperlinks><hyperlink ref="B3" location="sheet-1"/></hyperlinks></worksheet>'
  }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
  const files = new Map([["/input.xlsx", source]]), args = ["--convert-to", "html", "/input.xlsx"];
  assert.equal(runSofficeCliSync(args, files).exitCode, 0);
  const expected = files.get("/input.html")!;
  const html = new TextDecoder().decode(expected).replaceAll(";text-align:right", "");
  assert.ok(html.includes('<td style="font-weight:bold;color:#FF0000;background-color:#000000">bold &amp; red</td>'));
  assert.ok(html.includes('<td style="color:#00AA00"><a href="#sheet-1">green</a></td>'));
  assert.ok(html.includes("<td>ordinary</td>"));
  const fs = new MemoryFileSystem();
  await fs.writeFile("/input.xlsx", source);
  const filesystem = new Proxy(fs, { get(target, key) {
    if (key === "readFile" || key === "writeFile") return () => { throw new Error("Whole-file I/O forbidden"); };
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  } });
  const result = await runSofficeFileCli(args, { filesystem, stdout: { async write() {} }, stderr: { async write() {} } });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(await fs.readFile("/input.html"), expected);
});

for (const route of ["command", "async", "sync"]) it(`preserves XLSX HTML italic, underline and strike (${route})`, async () => {
  const original = new Uint8Array(readFileSync(new URL("./fixtures/font-emphasis.xlsx", import.meta.url)));
  let baseline = "";
  for (const [properties, css] of [
    ["", ""],
    ["<i/>", ";font-style:italic"],
    ["<u/>", ";text-decoration:underline"],
    ["<strike/>", ";text-decoration:line-through"],
    ['<i val="true"/><u val="single"/><strike val="on"/>', ";font-style:italic;text-decoration:underline line-through"],
    ['<i val="0"/><u val="none"/><strike val="false"/>', ""],
    ['<i val="false"/><strike val="off"/>', ""],
    ['<i val="off"/><strike val="0"/>', ""]
  ]) {
    const entries = readZipArchiveEntries(original);
    const styles = new TextDecoder().decode(entries.get("xl/styles.xml"));
    entries.set("xl/styles.xml", new TextEncoder().encode(styles.replace("<b/>", "<b/>" + properties)));
    const source = createStoredZipArchive(Object.fromEntries(entries));
    const files = new Map([["/input.xlsx", source]]), fs = new MemoryFileSystem();
    await fs.writeFile("/input.xlsx", source);
    const args = ["--headless", "--convert-to", "html", "/input.xlsx"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} }
    });
    assert.equal(result.exitCode, 0);
    const html = new TextDecoder().decode(route === "command" ? await fs.readFile("/input.html") : files.get("/input.html")).replaceAll(";text-align:right", "");
    const cell = `<td style="font-weight:bold;color:#FF0000${css};font-size:11pt;font-family:&quot;Calibri&quot;">3</td>`;
    assert.equal(html.split(cell).length - 1, 2, properties);
    if (!properties) baseline = html;
    assert.equal(css ? html.replaceAll(css!, "") : html, baseline, "Only the selected cells' font effects change");
    assert.deepEqual(route === "command" ? await fs.readFile("/input.xlsx") : files.get("/input.xlsx"), source);
  }
});

for (const route of ["command", "async", "sync"]) it(`keeps white and black headings on their explicit or inherited fill (${route})`, async () => {
  const source = createStoredZipArchive(Object.fromEntries(Object.entries({
    "xl/styles.xml": '<styleSheet><cellXfs><xf fontId="0" fillId="0"/><xf fontId="1" fillId="1"/><xf fontId="2" xfId="0"/><xf fontId="1" fillId="0" xfId="0"/></cellXfs><cellStyleXfs><xf fillId="1"/></cellStyleXfs><fonts><font/><font><b/><color rgb="FFFFFFFF"/></font><font><color rgb="FF000000"/></font></fonts><fills><fill><patternFill patternType="none"><fgColor rgb="FFFF0000"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FF666699"/><bgColor indexed="64"/></patternFill></fill></fills></styleSheet>',
    ...Object.fromEntries([1, 2, 3].map(n => [`xl/worksheets/sheet${n}.xml`, '<worksheet><sheetData><row><c s="1" t="inlineStr"><is><t>White heading</t></is></c><c s="2" t="inlineStr"><is><t>Black heading</t></is></c><c t="inlineStr"><is><t>ordinary</t></is></c><c s="3" t="inlineStr"><is><t>reset</t></is></c></row><row hidden="1"><c s="1" t="inlineStr"><is><t>hidden</t></is></c></row></sheetData><hyperlinks><hyperlink ref="B1" location="sheet-1"/></hyperlinks></worksheet>']))
  }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
  const before = source.slice(), files = new Map([["/input.xlsx", source]]), fs = new MemoryFileSystem();
  await fs.writeFile("/input.xlsx", source);
  const args = ["--convert-to", "html", "/input.xlsx"];
  const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} }
  });
  assert.equal(result.exitCode, 0);
  const output = route === "command" ? await fs.readFile("/input.html") : files.get("/input.html")!;
  const html = new TextDecoder().decode(output).replaceAll(";text-align:right", "");
  assert.equal(html.split('<table cellspacing="0">').length - 1, 3, "Every sheet must keep adjacent fills contiguous");
  for (const cell of ['<td style="font-weight:bold;color:#FFFFFF;background-color:#666699">White heading</td>', '<td style="color:#000000;background-color:#666699"><a href="#sheet-1">Black heading</a></td>', '<td>ordinary</td>', '<td style="font-weight:bold;color:#FFFFFF">reset</td>'])
    assert.equal(html.split(cell).length - 1, 3, cell);
  assert.ok(!html.includes("hidden"));
  assert.deepEqual(source, before);
  assert.equal(runSofficeCliSync(args, files).exitCode, 0);
  assert.deepEqual(output, files.get("/input.html"));
});
