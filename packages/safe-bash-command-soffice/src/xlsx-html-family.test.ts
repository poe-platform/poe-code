import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

for (const route of ["command", "async", "sync", "retained"]) it(`preserves default, inherited and per-cell XLSX HTML font families (${route})`, async () => {
  const outputs: string[] = [];
  for (const family of ["Arial", "Times New Roman", "A &amp; &quot;B&quot; &apos;C&apos; \\ D&#10;E"]) {
    const size = 10, cellSize = 24;
    const cssFamily = family === "Arial" || family === "Times New Roman" ? family : "A &amp; \\&quot;B\\&quot; 'C' \\\\ D\\a E";
    const source = createStoredZipArchive(Object.fromEntries(Object.entries({
      "xl/styles.xml": `<styleSheet><fonts><font><name val="Arial"/><sz val="${size}"/></font><font><name val="${family}"/><sz val="${cellSize}"/><b/><i/><u/><strike/><color rgb="FF123456"/></font><font/></fonts><fills><fill/><fill><patternFill patternType="solid"><fgColor rgb="FFABCDEF"/></patternFill></fill></fills><cellStyleXfs><xf fontId="1" fillId="1"/></cellStyleXfs><cellXfs><xf fontId="0" fillId="0"/><xf xfId="0"/><xf fontId="1" fillId="0"/><xf fontId="2" fillId="0"/></cellXfs></styleSheet>`,
      "xl/worksheets/sheet1.xml": '<worksheet><sheetData><row ht="30"><c t="inlineStr"><is><t>default</t></is></c><c s="1" t="inlineStr"><is><t>inherited</t></is></c><c s="2" t="inlineStr"><is><t>explicit</t></is></c><c s="3" t="inlineStr"><is><t>unspecified</t></is></c></row></sheetData></worksheet>'
    }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
    const files = new Map([["/input.xlsx", source]]), fs = new MemoryFileSystem();
    await fs.writeFile("/input.xlsx", source);
    const args = ["--convert-to", "html", "/input.xlsx"];
    const filesystem = new Proxy(fs, { get(target, key) {
      if (key === "readFile" || key === "writeFile") return () => { throw new Error("Whole-file I/O forbidden"); };
      const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
    } });
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "retained" ? await runSofficeFileCli(args, { filesystem, stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } })
      : await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
    assert.equal(result.exitCode, 0, stderr);
    const output = ["command", "retained"].includes(route) ? await fs.readFile("/input.html") : files.get("/input.html")!;
    const html = new TextDecoder().decode(output);
    assert.ok(html.includes(`<td style="font-size:${size}pt;font-family:&quot;Arial&quot;">default</td>`), html);
    const emphasis = "font-weight:bold;color:#123456;font-style:italic;text-decoration:underline line-through";
    assert.ok(html.includes(`<td style="${emphasis};background-color:#ABCDEF;font-size:${cellSize}pt;font-family:&quot;${cssFamily}&quot;">inherited</td>`), html);
    assert.ok(html.includes(`<td style="${emphasis};font-size:${cellSize}pt;font-family:&quot;${cssFamily}&quot;">explicit</td>`), html);
    assert.ok(html.includes('<td>unspecified</td>'), html);
    assert.ok(html.includes('<tr style="height:30pt">'), html);
    assert.deepEqual(await fs.readFile("/input.xlsx"), source);
    assert.equal(runSofficeCliSync(args, files).exitCode, 0);
    assert.deepEqual(output, files.get("/input.html"));
    outputs.push(html);
  }
  assert.notEqual(outputs[0], outputs[1]);
});

// XLS source: Apache POI test-data/spreadsheet/rk.xls at
// 52401ba0d834014c098a60873f24022ee401df3f. XLSX controls change only A1's font family.
for (const route of ["command", "async", "sync", "retained"]) it(`preserves font families in XLS/XLSX controls (${route})`, async () => {
  for (const [name, family, size] of [["fontArial-tall.xlsx", "Arial", 24], ["fontTimes-tall.xlsx", "Times New Roman", 24], ["input.xls", "Arial", 10]] as const) {
    if (route === "sync" && name.endsWith(".xls")) continue; // XLS import is asynchronous.
    const source = new Uint8Array(readFileSync(new URL(`./fixtures/font-family-${name}`, import.meta.url)));
    const input = name.endsWith(".xls") ? "/input.xls" : "/input.xlsx";
    const files = new Map([[input, source]]), fs = new MemoryFileSystem();
    await fs.writeFile(input, source);
    const args = ["--headless", "--convert-to", "html", input];
    let stderr = "";
    const streams = { stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } } };
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "retained" ? await runSofficeFileCli(args, { filesystem: fs, ...streams })
      : await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...streams });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const html = new TextDecoder().decode(["command", "retained"].includes(route) ? await fs.readFile("/input.html") : files.get("/input.html"));
    assert.ok(html.includes(`font-size:${size}pt;font-family:&quot;${family}&quot;`), html);
    if (size === 24) {
      assert.ok(html.includes('style="height:40pt"'), html);
      assert.ok(html.includes('style="width:148px"'), html);
      assert.ok(html.includes(">Wi1</td>"), html);
    }
    assert.deepEqual(await fs.readFile(input), source);
  }
});
