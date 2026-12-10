import assert from "node:assert/strict";
import { it } from "node:test";
import { parse, type DefaultTreeAdapterMap } from "parse5";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const cell = (text: string) => `<table:table-cell office:value-type="string"><text:p>${text}</text:p></table:table-cell>`;
const source = createStoredZipArchive({ "content.xml": encode(`<office:document-content
 xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"
 xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:spreadsheet>
 <table:table table:name="Grid"><table:table-row table:number-rows-repeated="2"/>
 <table:table-row><table:table-cell table:number-columns-repeated="2"/>${cell("Left &amp; &lt;right&gt;")}<table:table-cell/>${cell("Right")}</table:table-row>
 <table:table-row/>
 <table:table-row table:number-rows-repeated="2">${cell("Bottom")}<table:table-cell table:number-columns-repeated="3"/>${cell("End")}<table:table-cell table:number-columns-repeated="16379"/></table:table-row>
 <table:table-row table:number-rows-repeated="1048570"><table:table-cell table:number-columns-repeated="16384"/></table:table-row></table:table>
 <table:table table:name="Merged"><table:table-row><table:table-cell office:value-type="string" table:number-columns-spanned="2" table:number-rows-spanned="2"><text:p>Merged</text:p></table:table-cell><table:covered-table-cell/>${cell("C1")}</table:table-row>
 <table:table-row><table:covered-table-cell table:number-columns-repeated="2"/>${cell("C2")}</table:table-row></table:table>
 </office:spreadsheet></office:body></office:document-content>`) });

type Node = DefaultTreeAdapterMap["node"];
function elements(node: Node, tag: string): DefaultTreeAdapterMap["element"][] {
  return [...("tagName" in node && node.tagName === tag ? [node] : []), ...("childNodes" in node ? node.childNodes.flatMap(child => elements(child, tag)) : [])];
}
function text(node: Node): string { return "value" in node ? node.value : "childNodes" in node ? node.childNodes.map(text).join("") : ""; }

// Marked controls derived from LibreOffice/core (MPL-2.0),
// sc/qa/unit/data/ods/miscemptyrepeatedrowheights.ods at 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573.
for (const variant of ["marked", "taller"]) it(`preserves repeated blank row heights (${variant}) with command/SDK parity`, async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL(`./fixtures/row-heights-${variant}.ods`, import.meta.url));
  const args = ["--headless", "--convert-to", "html", "/input.ods"];
  const files = new Map<string, Uint8Array>([["/input.ods", source]]);
  const result = await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.ods", source);
  const command = await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } } });
  assert.equal(command.exitCode, 0);
  assert.deepEqual(await readFuseFile(fs, "/input.html"), files.get("/input.html"));
  assert.deepEqual(await readFuseFile(fs, "/input.ods"), new Uint8Array(source));
  assert.deepEqual(files.get("/input.ods"), source);
  const rows = elements(parse(new TextDecoder().decode(files.get("/input.html"))), "tr");
  assert.equal(rows.length, 22);
  const labels = new Map([[0, "TOP"], [5, "TALL"], [11, "AUTO"], [17, "LAST"], [21, "BOTTOM"]]);
  for (const [index, row] of rows.entries()) {
    assert.deepEqual(elements(row, "td").map(text), [labels.get(index) ?? ""]);
    const height = row.attrs.find(attr => attr.name === "style")?.value;
    assert.ok(height && height.startsWith("height:"), `row ${index + 1} has a stored height`);
    const points = Number.parseFloat(height.slice("height:".length));
    const mm = index < 5 ? 5.29 : index < 11 ? (variant === "taller" ? 21.16 : 10.58) : index < 17 ? 4.52 : 17.67;
    assert.ok(Math.abs(points - mm * 72 / 25.4) < 0.01, `row ${index + 1}: ${points}pt`);
    assert.ok(height.endsWith("pt"));
  }
});

for (const route of ["sdk", "command"]) it(`preserves ODS HTML coordinates and merged sheets via ${route}`, async () => {
  let bytes: Uint8Array;
  const args = ["--headless", "--convert-to", "html", "/grid.ods"];
  if (route === "sdk") {
    const files = new Map([["/grid.ods", source]]);
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(files.get("/grid.ods"), source);
    bytes = files.get("/grid.html")!;
  } else {
    const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/grid.ods", source);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/grid.ods"), source);
    bytes = await readFuseFile(fs, "/grid.html");
  }
  assert.ok(bytes.length < 10000, "trailing empty areas are not expanded");
  const tables = elements(parse(new TextDecoder().decode(bytes)), "table");
  assert.equal(tables.length, 2);
  for (const table of tables) assert.equal(table.attrs.find(attr => attr.name === "cellspacing")?.value, "0",
    "spreadsheet cells must be contiguous without changing separate border semantics");
  assert.deepEqual(elements(tables[0]!, "tr").map(row => elements(row, "td").map(text)), [
    ["", "", "", "", ""], ["", "", "", "", ""], ["", "", "Left & <right>", "", "Right"],
    ["", "", "", "", ""], ["Bottom", "", "", "", "End"], ["Bottom", "", "", "", "End"]
  ]);
  const rows = elements(tables[1]!, "tr");
  assert.deepEqual(rows.map(row => elements(row, "td").map(text)), [["Merged", "C1"], ["C2"]]);
  const merged = elements(rows[0]!, "td")[0]!;
  assert.equal(merged.attrs.find(attr => attr.name === "colspan")?.value, "2");
  assert.equal(merged.attrs.find(attr => attr.name === "rowspan")?.value, "2");
});

it("bounds sparse row height metadata without expanding trailing repeats", async () => {
  const { odsHtml } = await import("./ods-html.js");
  const { defaultSsconvertLimits } = await import("@poe-code/spreadsheet-engine");
  const book = { sheets: [{ id: "grid", name: "Grid", cells: [
    { row: 3, column: 0, value: { kind: "string" as const, value: "End" } }
  ], rows: [{ index: 3, repetitions: 1048573, sizePoints: 30 }, { index: 1, repetitions: 2, sizePoints: 20 }] }] };
  const controller = new AbortController();
  const context = { signal: controller.signal, limits: defaultSsconvertLimits, own() {}, environment: { env: {}, locale: "C", timezone: "UTC" } };
  const output = await odsHtml.write!(book, [], context);
  assert.ok(output.length < 1000);
  const rows = elements(parse(new TextDecoder().decode(output)), "tr");
  assert.deepEqual(rows.map(row => row.attrs.find(attr => attr.name === "style")?.value),
    [undefined, "height:20pt", "height:20pt", "height:30pt"]);
  await assert.rejects(odsHtml.write!(book, [], { ...context, limits: { ...context.limits, workbookWork: 5 } }), /work limit/);
  controller.abort();
  await assert.rejects(odsHtml.write!(book, [], context), /abort/i);
});

it("retains materialized blank and empty-string styles without extending the grid", async () => {
  const { odsHtml } = await import("./ods-html.js");
  const { defaultSsconvertLimits } = await import("@poe-code/spreadsheet-engine");
  const style = { gnumeric: { attributes: [
    { namespace: "", name: "Shade", value: "1" },
    { namespace: "", name: "Back", value: "ffff:ffff:0" }
  ] } };
  const book = { sheets: [{ id: "grid", name: "Grid", cells: [
    { row: 0, column: 0, value: { kind: "blank" as const }, style },
    { row: 0, column: 1, value: { kind: "string" as const, value: "" }, style },
    { row: 0, column: 2, value: { kind: "string" as const, value: "End" } },
    { row: 1048575, column: 16383, value: { kind: "blank" as const }, style }
  ] }] };
  const output = await odsHtml.write!(book, [], { signal: new AbortController().signal,
    limits: defaultSsconvertLimits, own() {}, environment: { env: {}, locale: "C", timezone: "UTC" } });
  const document = parse(new TextDecoder().decode(output));
  assert.equal(elements(document, "tr").length, 1);
  const cells = elements(document, "td");
  assert.deepEqual(cells.map(text), ["", "", "End"]);
  assert.deepEqual(cells.map(td => td.attrs.find(attr => attr.name === "style")?.value),
    ["background-color:#ffff00;font-size:10pt", "background-color:#ffff00;font-size:10pt", "font-size:10pt"]);
});

it("preserves the HTML destination when row geometry exceeds the output limit", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("./fixtures/row-heights-taller.ods", import.meta.url));
  const saved = encode("existing destination");
  const filesystem = createMemoryFuseFileSystem();
  await writeFuseFile(filesystem, "/input.ods", source); await writeFuseFile(filesystem, "/input.html", saved);
  await assert.rejects(runSofficeFileCli(["--convert-to", "html", "/input.ods"], {
    filesystem:filesystem, limits: { maxOutputBytes: 100 }, stdout: { async write() {} }, stderr: { async write() {} }
  }), /limit/i);
  assert.deepEqual(await readFuseFile(filesystem, "/input.html"), saved);
  assert.deepEqual(await readFuseFile(filesystem, "/input.ods"), new Uint8Array(source));
});

// LibreOffice/core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573,
// sc/qa/unit/data/ods/tdf134161.ods (MPL-2.0).
// SHA256: 9dd57a6ae1fbafcdd91e554990c0f0ad83052b4a01784c564a5eeb5c6ebe39fa.
it("keeps the trading workbook's headings and U2 value in their original columns", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("./fixtures/html-grid.ods", import.meta.url));
  const files = new Map<string, Uint8Array>([["/input.ods", source]]);
  const result = await runSofficeCli(["--convert-to", "html", "/input.ods"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const bytes = files.get("/input.html")!;
  assert.ok(bytes.length < 1000000);
  const tables = elements(parse(new TextDecoder().decode(bytes)), "table");
  assert.equal(tables.length, 2);
  const rows = elements(tables[0]!, "tr");
  const first = elements(rows[0]!, "td").map(text);
  assert.equal(first[0], "");
  assert.equal(first[1], "VRSN");
  const grid: string[][] = [];
  for (const [row, node] of rows.entries()) {
    grid[row] ??= [];
    let column = 0;
    for (const cell of elements(node, "td")) {
      while (grid[row]![column] !== undefined) column++;
      const width = Number(cell.attrs.find(attr => attr.name === "colspan")?.value ?? 1);
      const height = Number(cell.attrs.find(attr => attr.name === "rowspan")?.value ?? 1);
      for (let y = row; y < row + height; y++) {
        grid[y] ??= [];
        for (let x = column; x < column + width; x++) grid[y]![x] = text(cell);
      }
      column += width;
    }
  }
  assert.equal(grid[1]![20], "$50,000");
  assert.ok(rows.length < 1000);
});

// LibreOffice/core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573,
// sc/qa/unit/data/ods/tdf162262_summarybelow.ods (MPL-2.0).
// SHA256: c8479d4660b402a82971f27d54ac3ae3777ea9a91f4281f9a6e0ca432dae2897.
// The plain control removes only Result's text-properties from styles.xml.
for (const route of ["sdk", "command"]) for (const variant of ["emphasis", "plain"]) {
  it(`preserves subtotal emphasis and ordinary detail cells (${route}, ${variant})`, async () => {
    const { readFile } = await import("node:fs/promises");
    const source = await readFile(new URL(`./fixtures/subtotal-${variant}.ods`, import.meta.url));
    const args = ["--headless", "--convert-to", "html", "/input.ods"];
    let output: Uint8Array;
    if (route === "sdk") {
      const files = new Map<string, Uint8Array>([["/input.ods", source]]);
      const result = await runSofficeCli(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(files.get("/input.ods"), source);
      output = files.get("/input.html")!;
    } else {
      const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.ods", source);
      const result = await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } } });
      assert.equal(result.exitCode, 0);
      assert.deepEqual(await readFuseFile(fs, "/input.ods"), new Uint8Array(source));
      output = await readFuseFile(fs, "/input.html");
    }
    const rows = elements(parse(new TextDecoder().decode(output)), "tr");
    assert.deepEqual(rows.map(row => elements(row, "td").map(text)), [
      ["Name", "Number"], ["Grand Sum", "30"], ["a Sum", "3"], ["a", "3"],
      ["b Sum", "2"], ["b", "2"], ["a Sum", "6"], ["a", "6"], ["c Sum", "15"],
      ["c", "3"], ["c", "8"], ["c", "4"], ["b Sum", "4"], ["b", "4"]
    ]);
    for (const [row, node] of rows.entries()) for (const cell of elements(node, "td")) {
      const styled = variant === "emphasis" && [1, 2, 4, 6, 8, 12].includes(row);
      assert.equal(elements(cell, "b").length, styled ? 1 : 0, `row ${row} bold`);
      assert.equal(elements(cell, "i").length, styled ? 1 : 0, `row ${row} italic`);
      assert.equal(elements(cell, "u").length, styled ? 1 : 0, `row ${row} underline`);
    }
  });
}

it("renders inherited font emphasis and explicit resets without exposing cell markup", async () => {
  const source = createStoredZipArchive({ "content.xml": encode(`<office:document-content
    xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"
    xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0"
    xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0">
    <office:automatic-styles>
      <style:style style:name="parent" style:family="table-cell"><style:text-properties fo:font-weight="bold" fo:font-style="italic" style:text-underline-style="solid"/></style:style>
      <style:style style:name="child" style:family="table-cell" style:parent-style-name="parent"/>
      <style:style style:name="reset" style:family="table-cell" style:parent-style-name="child"><style:text-properties fo:font-weight="normal" fo:font-style="normal" style:text-underline-style="none"/></style:style>
    </office:automatic-styles><office:body><office:spreadsheet><table:table table:name="Inherited">
    <table:table-row>${["child", "reset"].map(style => `<table:table-cell table:style-name="${style}" office:value-type="string"><text:p>&lt;script&gt;&amp;</text:p></table:table-cell>`).join("")}</table:table-row>
    </table:table></office:spreadsheet></office:body></office:document-content>`) });
  const files = new Map([["/input.ods", source]]);
  const result = await runSofficeCli(["--convert-to", "html", "/input.ods"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const document = parse(new TextDecoder().decode(files.get("/input.html")));
  const cells = elements(document, "td");
  assert.deepEqual(cells.map(text), ["<script>&", "<script>&"]);
  assert.equal(elements(document, "script").length, 0);
  for (const tag of ["b", "i", "u"]) assert.deepEqual(cells.map(cell => elements(cell, tag).length), [1, 0]);
});

// LibreOffice/core (MPL-2.0), sc/qa/unit/data/ods/hidden-empty-rows.ods at
// 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573. Bounded controls insert a visible
// start row; bounded-visible additionally removes the collapsed-row flag.
for (const fixture of ["hidden-empty-rows", "bounded-hidden", "bounded-visible"]) {
  it(`respects repeated row visibility with command/async parity (${fixture})`, async () => {
    const { readFile } = await import("node:fs/promises");
    const { readZipArchiveEntries } = await import("./index.js");
    const source = await readFile(new URL(`./fixtures/${fixture}.ods`, import.meta.url));
    const files = new Map<string, Uint8Array>([["/input.ods", source]]);
    const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.ods", source);
    for (const format of ["html", "csv", "xlsx"]) {
      const args = ["--headless", "--convert-to", format, "/input.ods"];
      const sdk = await runSofficeCli(args, files);
      assert.equal(sdk.exitCode, 0, sdk.stderr);
      assert.equal(sdk.stderr, "");
      const command = await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } } });
      assert.equal(command.exitCode, 0);
      const output = files.get(`/input.${format}`)!;
      const commandOutput = await readFuseFile(fs, `/input.${format}`);
      // ZIP timestamps can differ when the two conversions cross a clock tick.
      if (format === "xlsx") assert.deepEqual(readZipArchiveEntries(commandOutput), readZipArchiveEntries(output));
      else assert.deepEqual(commandOutput, output);
      const bounded = fixture !== "hidden-empty-rows";
      if (format === "html") {
        const rows = elements(parse(new TextDecoder().decode(output)), "tr");
        assert.deepEqual(rows.map(row => elements(row, "td").map(text)), [
          ...(bounded ? [["Visible start"]] : []),
          ...(fixture === "bounded-visible" ? [[""], [""], [""]] : []), ["row with data"]
        ]);
        assert.ok(rows.every(row => row.attrs.some(attr => attr.name === "style" && attr.value.startsWith("height:"))));
      } else if (format === "csv") {
        assert.equal(new TextDecoder().decode(output), `${bounded ? '"Visible start"\n' : ""}\n\n\n"row with data"\n`);
      } else {
        const xml = new TextDecoder().decode(readZipArchiveEntries(output).get("xl/worksheets/sheet1.xml"));
        assert.ok(xml.includes(`r="A${bounded ? 5 : 4}"`));
        assert.equal(xml.split('hidden="1"').length - 1, fixture === "bounded-visible" ? 0 : 3);
      }
    }
    assert.deepEqual(files.get("/input.ods"), source);
    assert.deepEqual(await readFuseFile(fs, "/input.ods"), new Uint8Array(source));
  });
}

// LibreOffice/core (MPL-2.0), sc/qa/unit/data/ods/formula-across-sheets.ods at
// 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573.
// SHA256: e63f058d75938fc5e4b1f39002100e0fdc1b21d3ef208a6ce41339cefc7f5434.
// The green control changes only ce5's solid background from yellow to green.
it("preserves solid ODS fills with command/async parity and a sparse used grid", async () => {
  const { readFile } = await import("node:fs/promises");
  const { runSofficeCliSync } = await import("./index.js");
  const outputs: string[] = [];
  for (const variant of ["solid-fills", "solid-fills-green"]) {
    const source = new Uint8Array(await readFile(new URL(`./fixtures/${variant}.ods`, import.meta.url)));
    const args = ["--headless", "--convert-to", "html", "/input.ods"];
    const files = new Map([["/input.ods", source]]);
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.ods", source);
    const command = await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } } });
    assert.equal(command.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), files.get("/input.html"));
    assert.deepEqual(await readFuseFile(fs, "/input.ods"), source);
    assert.deepEqual(files.get("/input.ods"), source);
    const html = new TextDecoder().decode(files.get("/input.html"));
    outputs.push(html);
    assert.ok(html.length < 10000, "styled trailing blanks remain sparse");
    const tables = elements(parse(html), "table");
    assert.deepEqual(tables.map(table => text(elements(table, "caption")[0]!)), ["indiceOrga", "Calculation", "Data"]);
    const expected = new Map([
      ["1:3:1", variant === "solid-fills" ? "#ffff00" : "#00ff00"],
      ["1:3:2", variant === "solid-fills" ? "#ffff00" : "#00ff00"],
      ["1:3:4", variant === "solid-fills" ? "#ffff00" : "#00ff00"],
      ["1:4:1", "#c0c0c0"], ["1:4:2", "#c0c0c0"], ["1:4:4", "#c0c0c0"], ["1:6:4", "#c0c0c0"],
      ["2:0:0", "#ffff99"], ["2:0:1", "#ffff99"], ["2:0:3", "#ffff99"], ["2:3:3", "#ffff00"]
    ]);
    for (const [sheet, table] of tables.entries()) for (const [row, tr] of elements(table, "tr").entries()) {
      let column = 0;
      for (const td of elements(tr, "td")) {
        const color = expected.get(`${sheet}:${row}:${column}`);
        assert.equal(td.attrs.find(attr => attr.name === "style")?.value.split(";").find(value => value.startsWith("background-color:")), color ? `background-color:${color}` : undefined,
          `${sheet}:${row}:${column}`);
        column += Number(td.attrs.find(attr => attr.name === "colspan")?.value ?? 1);
      }
    }
    const saved = encode("existing destination"); files.set("/input.html", saved);
    const sync = runSofficeCliSync(args, files);
    assert.notEqual(sync.exitCode, 0);
    assert.ok(sync.stderr.includes("async"), sync.stderr);
    assert.deepEqual(files.get("/input.html"), saved);
  }
  assert.equal(outputs[1]!.split("background-color:#00ff00").length - 1, 3);
  assert.equal(outputs[1]!.replaceAll("background-color:#00ff00", "background-color:#ffff00"), outputs[0],
    "the color-only control preserves all values, merges, heights and other markup");
});

it("preserves inherited solid fills, white and transparent cells, links and hidden sheets", async () => {
  const source = createStoredZipArchive({ "content.xml": encode(`<office:document-content
    xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"
    xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0"
    xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink">
    <office:automatic-styles>
      <style:style style:name="parent" style:family="table-cell"><style:table-cell-properties fo:background-color="#12ab34"/></style:style>
      <style:style style:name="child" style:family="table-cell" style:parent-style-name="parent"/>
      <style:style style:name="white" style:family="table-cell"><style:table-cell-properties fo:background-color="#ffffff"/></style:style>
      <style:style style:name="transparent" style:family="table-cell"><style:table-cell-properties fo:background-color="transparent"/></style:style>
      <style:style style:name="hidden" style:family="table"><style:table-properties table:display="false"/></style:style>
    </office:automatic-styles><office:body><office:spreadsheet>
      <table:table table:name="Visible"><table:table-row>
        ${["child", "white", "transparent"].map(style => `<table:table-cell table:style-name="${style}" office:value-type="string"><text:p><text:a xlink:href="https://example.com/?a=1&amp;b=2">${style}</text:a></text:p></table:table-cell>`).join("")}
      </table:table-row></table:table>
      <table:table table:name="Hidden" table:style-name="hidden"><table:table-row>${cell("secret")}</table:table-row></table:table>
    </office:spreadsheet></office:body></office:document-content>`) });
  const files = new Map([["/input.ods", source]]);
  const result = await runSofficeCli(["--convert-to", "html", "/input.ods"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const document = parse(new TextDecoder().decode(files.get("/input.html")));
  assert.equal(elements(document, "table").length, 1);
  const cells = elements(document, "td");
  assert.deepEqual(cells.map(text), ["child", "white", "transparent"]);
  assert.deepEqual(cells.map(td => td.attrs.find(attr => attr.name === "style")?.value),
    ['background-color:#12ab34;font-family:"Sans";font-size:10pt', 'background-color:#ffffff;font-family:"Sans";font-size:10pt', 'font-family:"Sans";font-size:10pt']);
  assert.deepEqual(elements(document, "a").map(a => a.attrs.find(attr => attr.name === "href")?.value),
    Array(3).fill("https://example.com/?a=1&b=2"));
});

// Same LibreOffice formula-across-sheets source as solid-fills. Only D4's
// style changes to ce5; the text control additionally inserts a marker.
it("preserves explicit blank fills inside the used grid with command/async parity", async () => {
  const { readFile } = await import("node:fs/promises");
  const outputs: string[] = [];
  for (const variant of ["solid-fills", "html-blank-fill", "html-text-fill"]) {
    const source = new Uint8Array(await readFile(new URL(`./fixtures/${variant}.ods`, import.meta.url)));
    const args = ["--headless", "--convert-to", "html", "/input.ods"];
    const files = new Map([["/input.ods", source]]);
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.ods", source);
    const command = await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } } });
    assert.equal(command.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), files.get("/input.html"));
    assert.deepEqual(await readFuseFile(fs, "/input.ods"), source);
    assert.deepEqual(files.get("/input.ods"), source);
    const html = new TextDecoder().decode(files.get("/input.html"));
    outputs.push(html);
    assert.ok(html.length < 20000);
    const table = elements(parse(html), "table")[1]!;
    const rows = elements(table, "tr");
    assert.equal(rows.length, 9);
    const cells = elements(rows[3]!, "td");
    assert.equal(cells.length, 7);
    assert.equal(text(cells[3]!), variant === "html-text-fill" ? "marker" : "");
    assert.equal(cells[3]!.attrs.find(attr => attr.name === "style")?.value,
      variant === "solid-fills" ? "font-size:10pt" : variant === "html-text-fill" ? 'background-color:#ffff00;text-align:center;font-family:"Arial";font-size:10pt' : "background-color:#ffff00;font-size:10pt");
    assert.equal(text(cells[5]!), "");
    assert.equal(cells[5]!.attrs.find(attr => attr.name === "style")?.value, "font-size:10pt");
    const saved = encode("existing destination");
    await writeFuseFile(fs, "/input.html", saved);
    await assert.rejects(runSofficeFileCli(args, { filesystem:fs, limits: { maxOutputBytes: 100 },
      stdout: { async write() {} }, stderr: { async write() {} } }), /limit/i);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), saved);
    assert.deepEqual(await readFuseFile(fs, "/input.ods"), source);
  }
  assert.equal(outputs[2]!.replace(';text-align:center;font-family:&quot;Arial&quot;;font-size:10pt">marker</td>', ';font-size:10pt"></td>'), outputs[1],
    "adding content preserves fills, borders, merges and row geometry");
  assert.equal(outputs[1]!.replace('<td style="background-color:#ffff00;font-size:10pt"></td>', '<td style="font-size:10pt"></td>'), outputs[0],
    "the blank style changes only D4's fill");
});

// Same LibreOffice formula-across-sheets source as solid-fills. The control
// changes only ce12's border to 3pt solid blue.
it("preserves ODS cell borders across command and async SDK exports", async () => {
  const { readFile } = await import("node:fs/promises");
  const outputs: string[] = [];
  for (const variant of ["solid-fills", "html-blue-border"]) {
    const source = new Uint8Array(await readFile(new URL(`./fixtures/${variant}.ods`, import.meta.url)));
    const files = new Map([["/input.ods", source]]);
    const args = ["--headless", "--convert-to", "html", "/input.ods"];
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.ods", source);
    const command = await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } } });
    assert.equal(command.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), files.get("/input.html"));
    assert.deepEqual(await readFuseFile(fs, "/input.ods"), source);
    assert.deepEqual(files.get("/input.ods"), source);
    const html = new TextDecoder().decode(files.get("/input.html"));
    outputs.push(html);
    assert.ok(html.length < 20000, "formatted trailing rows remain sparse");
    const tables = elements(parse(html), "table");
    const rows = elements(tables[2]!, "tr");
    for (let row = 1; row <= 3; row++) for (const td of elements(rows[row]!, "td").slice(0, 4)) {
      const css = td.attrs.find(attr => attr.name === "style")?.value ?? "";
      const border = variant === "html-blue-border" && row === 1 ? "3pt solid #0000ff" : "0.75pt solid #000000";
      for (const side of ["top", "bottom", "left", "right"]) assert.ok(css.includes(`border-${side}:${border}`), css);
    }
    const first = elements(tables[0]!, "td")[0]!;
    assert.ok(!first.attrs.find(attr => attr.name === "style")?.value.includes("border-"));
  }
  assert.equal(outputs[1]!.split("3pt solid #0000ff").length - 1, 20);
  assert.equal(outputs[1]!.replaceAll("3pt solid #0000ff", "0.75pt solid #000000"), outputs[0],
    "only the five selected cells' borders change; values, merges, links and heights stay identical");
});

it("preserves inherited per-side borders and resets alongside borderless blank cells", async () => {
  const source = createStoredZipArchive({ "content.xml": encode(`<office:document-content
    xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"
    xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0"
    xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0">
    <office:automatic-styles>
      <style:style style:name="parent" style:family="table-cell"><style:table-cell-properties
        fo:border-top="1.5pt solid #123456" fo:border-bottom="3pt double #ff0000"
        fo:border-left="0.75pt dashed #00ff00" fo:border-right="0.5pt dotted #0000ff"/></style:style>
      <style:style style:name="child" style:family="table-cell" style:parent-style-name="parent"/>
      <style:style style:name="reset" style:family="table-cell" style:parent-style-name="child"><style:table-cell-properties fo:border="none"/></style:style>
    </office:automatic-styles><office:body><office:spreadsheet><table:table table:name="Borders">
      <table:table-row><table:table-cell/>${["child", "reset"].map(style => `<table:table-cell table:style-name="${style}" office:value-type="string"><text:p>${style}</text:p></table:table-cell>`).join("")}</table:table-row>
    </table:table></office:spreadsheet></office:body></office:document-content>`) });
  const files = new Map([["/input.ods", source]]);
  const result = await runSofficeCli(["--convert-to", "html", "/input.ods"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const cells = elements(parse(new TextDecoder().decode(files.get("/input.html"))), "td");
  assert.deepEqual(cells.map(text), ["", "child", "reset"]);
  const styles = cells.map(td => td.attrs.find(attr => attr.name === "style")?.value);
  assert.equal(styles[0], "font-size:10pt");
  assert.equal(styles[2], 'font-family:"Sans";font-size:10pt');
  for (const border of ["top:1.5pt solid #123456", "bottom:3pt double #ff0000", "left:0.75pt dashed #00ff00", "right:0.5pt dotted #0000ff"]) {
    assert.ok(styles[1]?.includes(`border-${border}`), styles[1]);
  }
});

// LibreOffice/core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573 (MPL-2.0),
// sc/qa/unit/data/ods/opencl/financial/Duration.ods, with formula caches removed.
// The wide control changes only the repeated column width from 0.889in to 1.5in.
it("preserves repeated ODS column widths through command and async SDK exports", async () => {
  const { readFile } = await import("node:fs/promises");
  const outputs: string[] = [];
  for (const [variant, width] of [["column-widths", 64.008], ["column-widths-wide", 108]] as const) {
    const source = new Uint8Array(await readFile(new URL(`./fixtures/${variant}.ods`, import.meta.url)));
    const args = ["--headless", "--convert-to", "html", "/input.ods"];
    const files = new Map([["/input.ods", source]]);
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.ods", source);
    const command = await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } } });
    assert.equal(command.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), files.get("/input.html"));
    assert.deepEqual(await readFuseFile(fs, "/input.ods"), source);
    assert.deepEqual(files.get("/input.ods"), source);
    const html = new TextDecoder().decode(files.get("/input.html"));
    outputs.push(html);
    const columns = elements(parse(html), "col");
    assert.equal(columns.length, 4);
    for (const column of columns) {
      const style = column.attrs.find(attr => attr.name === "style")?.value;
      assert.ok(style);
      assert.ok(style.startsWith("width:") && style.endsWith("pt"), style);
      assert.ok(Math.abs(Number.parseFloat(style.slice(6)) - width) < 0.001, style);
    }
  }
  assert.notEqual(outputs[0], outputs[1]);
  assert.equal(outputs[0]!.slice(outputs[0]!.indexOf("<tr")), outputs[1]!.slice(outputs[1]!.indexOf("<tr")),
    "the width-only control preserves all rows, cell values and formats");
});

it("bounds sparse repeated column widths to the used grid", async () => {
  const { odsHtml } = await import("./ods-html.js");
  const { defaultSsconvertLimits } = await import("@poe-code/spreadsheet-engine");
  const book = { sheets: [{ id: "grid", name: "Grid", cells: [
    { row: 0, column: 4, value: { kind: "string" as const, value: "End" } }
  ], columns: [{ index: 3, repetitions: 16381, sizePoints: 108 }, { index: 1, repetitions: 2, sizePoints: 30 }] },
  { id: "empty", name: "Empty", cells: [], columns: [{ index: 0, repetitions: 16384, sizePoints: 108 }] }] };
  const controller = new AbortController();
  const context = { signal: controller.signal, limits: defaultSsconvertLimits, own() {}, environment: { env: {}, locale: "C", timezone: "UTC" } };
  const output = await odsHtml.write!(book, [], context);
  assert.ok(output.length < 1000);
  const columns = elements(parse(new TextDecoder().decode(output)), "col");
  assert.deepEqual(columns.map(column => column.attrs.find(attr => attr.name === "style")?.value),
    [undefined, "width:30pt", "width:30pt", "width:108pt", "width:108pt"]);
  await assert.rejects(odsHtml.write!(book, [], { ...context, limits: { ...context.limits, workbookWork: 15 } }), /work limit/);
  controller.abort();
  await assert.rejects(odsHtml.write!(book, [], context), /abort/i);
});

for (const [alignment, expected] of [["start", "left"], ["center", "center"], ["end", "right"], ["justify", "justify"]]) {
  it(`preserves resolved ${alignment} alignment with command/SDK parity`, async () => {
    const namespaces = `xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"
      xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0"
      xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"`;
    const source = createStoredZipArchive({
      "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>
        <style:default-style style:family="table-cell"><style:paragraph-properties fo:text-align="${alignment}"/></style:default-style>
        <style:style style:name="named" style:family="table-cell"><style:paragraph-properties fo:text-align="${alignment}"/></style:style>
      </office:styles></office:document-styles>`),
      "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles>
        <style:style style:name="child" style:family="table-cell" style:parent-style-name="named"/>
        <style:style style:name="reset" style:family="table-cell" style:parent-style-name="named"><style:paragraph-properties fo:text-align="start"/></style:style>
        <style:style style:name="column" style:family="table-column"><style:table-column-properties style:column-width="100pt"/></style:style>
        <style:style style:name="row" style:family="table-row"><style:table-row-properties style:row-height="30pt"/></style:style>
      </office:automatic-styles><office:body><office:spreadsheet><table:table table:name="Alignment">
        <table:table-column table:style-name="column" table:number-columns-repeated="4"/>
        <table:table-row table:style-name="row">${["named", "child", "", "reset"].map(style =>
          `<table:table-cell ${style ? `table:style-name="${style}"` : ""} office:value-type="float" office:value="42"><text:p>42</text:p></table:table-cell>`).join("")}</table:table-row>
      </table:table></office:spreadsheet></office:body></office:document-content>`)
    });
    const args = ["--headless", "--convert-to", "html", "/alignment.ods"];
    const files = new Map([["/alignment.ods", source]]);
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/alignment.ods", source);
    const command = await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } } });
    assert.equal(command.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/alignment.html"), files.get("/alignment.html"));
    assert.deepEqual(await readFuseFile(fs, "/alignment.ods"), source);
    assert.deepEqual(files.get("/alignment.ods"), source);
    const document = parse(new TextDecoder().decode(files.get("/alignment.html")));
    const cells = elements(document, "td");
    assert.deepEqual(cells.map(text), ["42", "42", "42", "42"]);
    assert.deepEqual(cells.map(td => td.attrs.find(attr => attr.name === "style")?.value.split(";").find(value => value.startsWith("text-align:"))),
      [`text-align:${expected}`, `text-align:${expected}`, `text-align:${expected}`, "text-align:left"]);
    assert.deepEqual(elements(document, "col").map(col => col.attrs.find(attr => attr.name === "style")?.value), Array(4).fill("width:100pt"));
    assert.deepEqual(elements(document, "tr").map(row => row.attrs.find(attr => attr.name === "style")?.value), ["height:30pt"]);
  });
}

// LibreOffice/core Duration.ods at 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573
// (MPL-2.0). Controls replace D's formulas with typed literals and widen columns;
// explicit differs only by assigning right alignment to the seven numeric cells.
it("automatically right-aligns numbers while keeping numeric-looking strings left", async () => {
  const { readFile } = await import("node:fs/promises");
  const outputs: Uint8Array[] = [];
  for (const variant of ["general", "explicit"]) {
    const source = new Uint8Array(await readFile(new URL(`./fixtures/alignment-${variant}.ods`, import.meta.url)));
    const files = new Map([["/input.ods", source]]);
    const args = ["--headless", "--convert-to", "html", "/input.ods"];
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.ods", source);
    const command = await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } } });
    assert.equal(command.exitCode, 0);
    const output = files.get("/input.html")!;
    outputs.push(output);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), output);
    assert.deepEqual(await readFuseFile(fs, "/input.ods"), source);
    assert.deepEqual(files.get("/input.ods"), source);
    const rows = elements(parse(new TextDecoder().decode(output)), "tr");
    const values = ["42", "42", "-42", "0", "1234.5", "-42", "1.25", "001.25", "-0.125", "100"];
    assert.equal(rows.length, values.length);
    for (const [index, row] of rows.entries()) {
      const cells = elements(row, "td");
      assert.equal(text(cells[3]!), values[index]);
      assert.equal(cells[3]!.attrs.find(attr => attr.name === "style")?.value.split(";").find(value => value.startsWith("text-align:")),
        [1, 5, 7].includes(index) ? undefined : "text-align:right");
      for (const cell of cells.slice(0, 3)) assert.equal(cell.attrs.find(attr => attr.name === "style")?.value.split(";").find(value => value.startsWith("text-align:")), "text-align:center");
    }
  }
  assert.deepEqual(outputs[0], outputs[1]);
});

it("uses cached value types for General alignment", async () => {
  const { odsHtml } = await import("./ods-html.js");
  const { defaultSsconvertLimits } = await import("@poe-code/spreadsheet-engine");
  const book = { sheets: [{ id: "grid", name: "Grid", cells: [
    { row: 0, column: 0, value: { kind: "blank" as const }, cachedResult: { kind: "number" as const, value: 42 } },
    { row: 0, column: 1, value: { kind: "number" as const, value: 42 }, cachedResult: { kind: "string" as const, value: "42" } }
  ].map(cell => ({ ...cell, style: { gnumeric: { attributes: [
    { namespace: "", name: "HAlign", value: "GNM_HALIGN_GENERAL" }
  ] } } })) }] };
  const output = await odsHtml.write!(book, [], { signal: new AbortController().signal,
    limits: defaultSsconvertLimits, own() {}, environment: { env: {}, locale: "C", timezone: "UTC" } });
  const cells = elements(parse(new TextDecoder().decode(output)), "td");
  assert.deepEqual(cells.map(text), ["42", "42"]);
  assert.deepEqual(cells.map(td => td.attrs.find(attr => attr.name === "style")?.value.split(";").find(value => value.startsWith("text-align:"))), ["text-align:right", undefined]);
});

for (const [alignment, expected] of [["center", "center"], ["end", "right"], ["start", "left"], ["justify", "justify"], [undefined, undefined]]) {
  it(`preserves resolved ODS HTML horizontal alignment (${alignment ?? "unspecified"}) with command/SDK parity`, async () => {
    const namespaces = `xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
      xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"
      xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"`;
    const paragraph = alignment ? `<style:paragraph-properties fo:text-align="${alignment}"/>` : "";
    const source = createStoredZipArchive({
      "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>
        <style:default-style style:family="table-cell">${paragraph}</style:default-style>
        <style:style style:name="named" style:family="table-cell">${paragraph}</style:style>
      </office:styles></office:document-styles>`),
      "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles>
        <style:style style:name="child" style:family="table-cell" style:parent-style-name="named"/>
        <style:style style:name="left" style:family="table-cell" style:parent-style-name="child"><style:paragraph-properties fo:text-align="left"/></style:style>
        <style:style style:name="right" style:family="table-cell" style:parent-style-name="child"><style:paragraph-properties fo:text-align="right"/></style:style>
        <style:style style:name="row" style:family="table-row"><style:table-row-properties style:row-height="24pt"/></style:style>
      </office:automatic-styles><office:body><office:spreadsheet><table:table table:name="Alignment">
        <table:table-row table:style-name="row">${[undefined, "named", "child", "left", "right"].map(style =>
          `<table:table-cell${style ? ` table:style-name="${style}"` : ""} office:value-type="float" office:value="42"><text:p>42</text:p></table:table-cell>`).join("")}
        <table:table-cell/>${cell("End")}</table:table-row>
      </table:table></office:spreadsheet></office:body></office:document-content>`)
    });
    const args = ["--headless", "--convert-to", "html", "/input.ods"];
    const files = new Map([["/input.ods", source]]);
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.ods", source);
    const command = await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } } });
    assert.equal(command.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), files.get("/input.html"));
    assert.deepEqual(await readFuseFile(fs, "/input.ods"), source);
    assert.deepEqual(files.get("/input.ods"), source);
    const document = parse(new TextDecoder().decode(files.get("/input.html")));
    const rows = elements(document, "tr"), cells = elements(document, "td");
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.attrs.find(attr => attr.name === "style")?.value, "height:24pt");
    assert.deepEqual(cells.map(text), ["42", "42", "42", "42", "42", "", "End"]);
    assert.deepEqual(cells.map(td => td.attrs.find(attr => attr.name === "style")?.value.split(";").find(value => value.startsWith("text-align:"))),
      [expected ?? "right", expected ?? "right", expected ?? "right", "left", "right", undefined, expected].map(value => value ? `text-align:${value}` : undefined));
    const { runSofficeCliSync } = await import("./index.js");
    const saved = encode("existing destination"); files.set("/input.html", saved);
    assert.notEqual(runSofficeCliSync(args, files).exitCode, 0);
    assert.deepEqual(files.get("/input.html"), saved);
  });
}
