import { xlsxHtmlColumns } from "./xlsx-html-columns.js";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { it } from "node:test";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

for (const size of [10, 20]) for (const width of [30.6640625, 60.6640625]) it(`preserves XLSX column widths across HTML routes (${width}, ${size}pt)`, async () => {
  const source = createStoredZipArchive({
    "xl/styles.xml": new TextEncoder().encode(`<styleSheet><fonts><font><name val="Arial"/><sz val="11"/></font><font><name val="Times New Roman"/><sz val="${size}"/></font><font><sz val="20"/></font></fonts><cellStyleXfs><xf fontId="0"/><xf fontId="1"/></cellStyleXfs><cellStyles><cellStyle name="Normal" builtinId="0" xfId="1"/></cellStyles><cellXfs><xf fontId="2"/></cellXfs></styleSheet>`),
    "xl/worksheets/sheet1.xml": new TextEncoder().encode(`<worksheet><sheetFormatPr defaultColWidth="10"/><cols><col min="1" max="1" width="${width}" customWidth="1"/><col min="2" max="2" width="25.5" customWidth="1"/><col min="4" max="16384" width="20"/></cols><sheetData><row><c t="inlineStr"><is><t>English</t></is></c><c t="inlineStr"><is><t>中文</t></is></c><c t="inlineStr"><is><t>default</t></is></c></row></sheetData><mergeCells><mergeCell ref="D2:F2"/></mergeCells></worksheet>`)
  });
  let expected: Uint8Array | undefined;
  for (const route of ["sync", "async", "command", "retained"]) {
    const files = new Map([["/input.xlsx", source]]), fs = new MemoryFileSystem();
    await fs.writeFile("/input.xlsx", source);
    const args = ["--convert-to", "html", "/input.xlsx"];
    const filesystem = new Proxy(fs, { get(target, key) {
      if (key === "readFile" || key === "writeFile") return () => { throw new Error("Whole-file I/O forbidden"); };
      const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
    } });
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "retained" ? await runSofficeFileCli(args, { filesystem, stdout: { async write() {} }, stderr: { async write() {} } })
      : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
    });
    assert.equal(result.exitCode, 0);
    const output = ["command", "retained"].includes(route) ? await fs.readFile("/input.html") : files.get("/input.html")!;
    const html = new TextDecoder().decode(output);
    assert.ok(html.includes(`<col span="1" style="width:${Math.round(width * size / 2 * 96 / 72)}px">`));
    assert.ok(html.includes(`<col span="1" style="width:${17 * size}px">`));
    assert.ok(html.includes(`<col span="1" style="width:${Math.round(10 * size / 2 * 96 / 72)}px">`));
    assert.ok(html.includes(`<col span="3" style="width:${Math.round(20 * size / 2 * 96 / 72)}px">`));
    assert.equal(html.split("<col ").length - 1, 4);
    assert.ok(html.includes("English</td>"));
    assert.ok(html.includes("中文</td>"));
    assert.equal(html.split("<tr").length - 1, 2);
    assert.deepEqual(files.get("/input.xlsx"), source);
    if (expected) assert.deepEqual(output, expected);
    expected = output;
  }
});

it("keeps large column ranges compact without exceeding HTML span limits", () => {
  const html = [...xlsxHtmlColumns({ ranges: [{ min: 1, max: 16384, width: 20 }] }, 16384, new AbortController().signal)];
  assert.equal(html.length, 19);
  assert.equal(html.filter(value => value === '<col span="1000" style="width:140px">\n').length, 16);
  assert.equal(html.at(-2), '<col span="384" style="width:140px">\n');
});

for (const digitWidth of [7, 10]) it(`sizes implicit columns and gaps using Normal digits (${digitWidth}px)`, () => {
  const render = (ranges: { min: number; max: number; width: number }[]) =>
    [...xlsxHtmlColumns({ digitWidth, ranges }, 3, new AbortController().signal)].join("");
  assert.ok(render([]).includes(`<col span="3" style="width:${8 * digitWidth + 5}px">`));
  assert.equal(render([{ min: 2, max: 2, width: 20 }]),
    `<colgroup>\n<col span="1" style="width:${8 * digitWidth + 5}px">\n<col span="1" style="width:${20 * digitWidth}px">\n<col span="1" style="width:${8 * digitWidth + 5}px">\n</colgroup>\n`);
});

// LibreOffice core (MPL-2.0), sc/qa/unit/data/xlsx/PivotTable_CachedDefinitionAndDataInSync.xlsx.
it("preserves implicit-width pivot workbook geometry across HTML routes", async () => {
  const source = new Uint8Array(readFileSync(new URL("./fixtures/implicit-column-widths.xlsx", import.meta.url)));
  let expected: Uint8Array | undefined;
  for (const route of ["sync", "async", "command", "retained"]) {
    const files = new Map([["/input.xlsx", source]]), fs = new MemoryFileSystem();
    await fs.writeFile("/input.xlsx", source);
    const args = ["--headless", "--convert-to", "html", "/input.xlsx"];
    const io = { filesystem: fs, stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); } } };
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "retained" ? await runSofficeFileCli(args, io)
      : await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: io.stdout, stderr: io.stderr });
    assert.equal(result.exitCode, 0);
    const output = ["command", "retained"].includes(route) ? await fs.readFile("/input.html") : files.get("/input.html")!;
    const html = new TextDecoder().decode(output);
    assert.ok(html.includes('<col span="11" style="width:70px">'));
    assert.equal(html.split("<table").length - 1, 2);
    assert.equal(html.split("</td>").filter(cell => !cell.endsWith("<td>")).length - 1, 63);
    assert.deepEqual(files.get("/input.xlsx"), source);
    assert.deepEqual(await fs.readFile("/input.xlsx"), source);
    if (expected) assert.deepEqual(output, expected);
    expected = output;
  }
});
