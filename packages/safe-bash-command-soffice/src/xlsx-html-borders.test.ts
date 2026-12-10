import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { xlsxMetadata } from "./xlsx-parts.js";

it("preserves XLSX per-side borders and color-only changes through CLI and SDK", async () => {
  const outputs: string[] = [];
  for (const color of ['indexed="8"', 'rgb="FFFF0000"']) {
    const input = createStoredZipArchive(Object.fromEntries(Object.entries({
      ...xlsxMetadata("Borders"),
      "xl/styles.xml": `<styleSheet><fonts><font/></fonts><fills><fill/><fill><patternFill patternType="solid"><fgColor rgb="FFABCDEF"/></patternFill></fill></fills><borders><border/><border><top style="thin"><color indexed="12"/></top><bottom style="medium"><color ${color}/></bottom><left style="dashed"/><right style="double"><color theme="4" tint="0.5"/></right></border></borders><cellStyleXfs><xf borderId="1"/></cellStyleXfs><cellXfs><xf borderId="0"/><xf borderId="1" fillId="1"><alignment horizontal="center"/></xf><xf xfId="0"/></cellXfs></styleSheet>`,
      "xl/theme/theme1.xml": '<theme><themeElements><clrScheme><accent1><srgbClr val="000000"/></accent1></clrScheme></themeElements></theme>',
      "xl/worksheets/sheet1.xml": '<worksheet><sheetData><row r="1"><c r="A1" s="1" t="inlineStr"><is><t>Subtotal</t></is></c><c r="B1"/></row><row r="2"><c r="A2" s="2"/></row></sheetData></worksheet>'
    }).map(([path, text]) => [path, new TextEncoder().encode(text)])));
    let expected: Uint8Array | undefined;
    for (const route of ["sync", "async", "file", "command"]) {
      const files = new Map([["/input.xlsx", input]]), fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.xlsx", input);
      const args = ["--headless", "--convert-to", "html", "/input.xlsx"];
      const stderr = { async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); } };
      const stdout = { async write() {} };
      const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, { filesystem:fs, stdout, stderr }) : await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr });
      assert.equal(result.exitCode, 0);
      const output = ["file", "command"].includes(route) ? await readFuseFile(fs, "/input.html") : files.get("/input.html")!;
      const html = new TextDecoder().decode(output);
      const borders = `border-top:1px solid #0000FF;border-bottom:2px solid #${color.startsWith("rgb") ? "FF0000" : "000000"};border-left:1px dashed #000000;border-right:3px double #7F7F7F`;
      assert.ok(html.includes(`background-color:#ABCDEF;text-align:center;${borders}">Subtotal</td><td></td>`), html);
      assert.ok(html.includes(`<td style="${borders}"></td>`), "blank styled cells retain inherited borders");
      if (expected) assert.deepEqual(output, expected);
      expected = output;
      assert.deepEqual(["file", "command"].includes(route) ? await readFuseFile(fs, "/input.xlsx") : files.get("/input.xlsx"), input);
    }
    outputs.push(new TextDecoder().decode(expected));
  }
  assert.notEqual(outputs[0], outputs[1]);
});

it("maps XLSX border line weights and patterns with custom and automatic colors", async () => {
  const cases = [
    ["none", ""], ["hair", "1px solid"], ["thin", "1px solid"], ["medium", "2px solid"], ["thick", "3px solid"],
    ["dotted", "1px dotted"], ["dashed", "1px dashed"], ["double", "3px double"], ["mediumDashed", "2px dashed"],
    ["dashDot", "1px dashed"], ["mediumDashDot", "2px dashed"], ["dashDotDot", "1px dashed"],
    ["mediumDashDotDot", "2px dashed"], ["slantDashDot", "2px dashed"]
  ];
  const input = createStoredZipArchive(Object.fromEntries(Object.entries({
    ...xlsxMetadata("Patterns"),
    "xl/styles.xml": `<styleSheet><fonts><font/></fonts><borders>${cases.map(([style]) => `<border><top style="${style}"><color indexed="0"/></top><bottom style="${style}"><color indexed="65"/></bottom></border>`).join("")}</borders><cellXfs>${cases.map((_, i) => `<xf borderId="${i}"/>`).join("")}</cellXfs><colors><indexedColors><rgbColor rgb="FF123456"/></indexedColors></colors></styleSheet>`,
    "xl/worksheets/sheet1.xml": `<worksheet><sheetData>${cases.map(([style], i) => `<row r="${i + 1}"><c r="A${i + 1}" s="${i}" t="inlineStr"><is><t>${style}</t></is></c></row>`).join("")}</sheetData></worksheet>`
  }).map(([path, text]) => [path, new TextEncoder().encode(text)])));
  const files = new Map([["/input.xlsx", input]]), args = ["--convert-to", "html", "/input.xlsx"];
  assert.equal(runSofficeCliSync(args, files).exitCode, 0);
  const expected = files.get("/input.html");
  const result = await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.html"), expected);
  const html = new TextDecoder().decode(expected);
  for (const [style, css] of cases) assert.ok(html.includes(css
    ? `<td style="border-top:${css} #123456;border-bottom:${css} #FFFFFF">${style}</td>`
    : `<td>${style}</td>`), html);
});
