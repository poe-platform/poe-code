import assert from "node:assert/strict";
import { it } from "node:test";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

for (const route of ["command", "async", "sync", "retained"]) it(`preserves default, inherited and per-cell XLSX HTML font sizes (${route})`, async () => {
  const outputs: string[] = [];
  for (const [size, cellSize] of [[10, 13.25], [20, 13.25], [10, 27.5]]) {
    const source = createStoredZipArchive(Object.fromEntries(Object.entries({
      "xl/styles.xml": `<styleSheet><fonts><font><sz val="${size}"/></font><font><sz val="${cellSize}"/><b/><i/><u/><strike/><color rgb="FF123456"/></font><font/></fonts><fills><fill/><fill><patternFill patternType="solid"><fgColor rgb="FFABCDEF"/></patternFill></fill></fills><cellStyleXfs><xf fontId="1" fillId="1"/></cellStyleXfs><cellXfs><xf fontId="0" fillId="0"/><xf xfId="0"/><xf fontId="1" fillId="0"/><xf fontId="2" fillId="0"/></cellXfs></styleSheet>`,
      "xl/worksheets/sheet1.xml": '<worksheet><sheetData><row ht="30"><c t="inlineStr"><is><t>default</t></is></c><c s="1" t="inlineStr"><is><t>inherited</t></is></c><c s="2" t="inlineStr"><is><t>explicit</t></is></c><c s="3" t="inlineStr"><is><t>unspecified</t></is></c></row></sheetData></worksheet>'
    }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
    const files = new Map([["/input.xlsx", source]]), fs = new MemoryFileSystem();
    await fs.writeFile("/input.xlsx", source);
    const args = ["--convert-to", "html", "/input.xlsx"];
    const filesystem = new Proxy(fs, { get(target, key) {
      if (key === "readFile" || key === "writeFile") return () => { throw new Error("Whole-file I/O forbidden"); };
      const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
    } });
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "retained" ? await runSofficeFileCli(args, { filesystem, stdout: { async write() {} }, stderr: { async write() {} } })
      : await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} } });
    assert.equal(result.exitCode, 0);
    const output = ["command", "retained"].includes(route) ? await fs.readFile("/input.html") : files.get("/input.html")!;
    const html = new TextDecoder().decode(output);
    assert.ok(html.includes(`<td style="font-size:${size}pt">default</td>`), html);
    const emphasis = "font-weight:bold;color:#123456;font-style:italic;text-decoration:underline line-through";
    assert.ok(html.includes(`<td style="${emphasis};background-color:#ABCDEF;font-size:${cellSize}pt">inherited</td>`), html);
    assert.ok(html.includes(`<td style="${emphasis};font-size:${cellSize}pt">explicit</td>`), html);
    assert.ok(html.includes('<td>unspecified</td>'), html);
    assert.ok(html.includes('<tr style="height:30pt">'), html);
    assert.deepEqual(await fs.readFile("/input.xlsx"), source);
    assert.equal(runSofficeCliSync(args, files).exitCode, 0);
    assert.deepEqual(output, files.get("/input.html"));
    outputs.push(html);
  }
  assert.equal(outputs[0]!.replaceAll("font-size:10pt", "font-size:20pt"), outputs[1]);
  // The inherited Normal font also determines the default column width.
  assert.equal(outputs[0]!.replaceAll("font-size:13.25pt", "font-size:27.5pt").replaceAll("width:83px", "width:168px"), outputs[2]);
});
