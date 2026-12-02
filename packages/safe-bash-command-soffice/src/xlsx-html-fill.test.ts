import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

// Apache POI FormatChoiceTests.xlsx, commit 52401ba0d834014c098a60873f24022ee401df3f.
// The control changes only solid fgColor indexed 47/42 to their explicit ARGB equivalents.
for (const route of ["command", "async", "sync", "file"]) it(`preserves indexed solid XLSX fills like explicit RGB (${route})`, async () => {
  const outputs: string[] = [];
  for (const name of ["indexed-fills", "indexed-fills-rgb"]) {
    const source = new Uint8Array(readFileSync(new URL(`./fixtures/${name}.xlsx`, import.meta.url)));
    const files = new Map([["/input.xlsx", source]]), fs = new MemoryFileSystem();
    await fs.writeFile("/input.xlsx", source);
    const args = ["--headless", "--convert-to", "html", "/input.xlsx"];
    let stderr = "";
    const streams = { stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } } };
    const result = route === "file" ? await runSofficeFileCli(args, { filesystem: fs, ...streams }) : route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), ...streams
    });
    assert.equal(result.exitCode, 0);
    assert.equal("stderr" in result ? result.stderr : stderr, "");
    const html = new TextDecoder().decode((route === "command" || route === "file") ? await fs.readFile("/input.html") : files.get("/input.html"));
    outputs.push(html);
    assert.equal(html.split('<table cellspacing="0">').length - 1, 2, "both sheets keep adjacent fills contiguous");
    assert.equal(html.split("background-color:#FFCC99").length - 1, 7);
    assert.equal(html.split("background-color:#CCFFCC").length - 1, 1);
    assert.ok(html.includes("font-style:italic"));
    assert.ok(html.indexOf('href="#sheet-1">Flags') < html.indexOf('href="#sheet-2">Tests'));
    assert.deepEqual((route === "command" || route === "file") ? await fs.readFile("/input.xlsx") : files.get("/input.xlsx"), source);
  }
  assert.equal(outputs[0], outputs[1], "All text, formatting and cell placement match the RGB control");
});

it("honors custom palette slots, RGB precedence, solid foregrounds and automatic colors in both HTML readers", async () => {
  const fills = [
    '<patternFill patternType="solid"><fgColor indexed="1"/><bgColor indexed="64"/></patternFill>',
    '<patternFill patternType="solid"><fgColor indexed="0"/></patternFill>',
    '<patternFill patternType="solid"><fgColor indexed="47"/></patternFill>',
    '<patternFill patternType="solid"><fgColor rgb="FF123456" indexed="1"/></patternFill>',
    ...["64", "65", "-1", "1.5", "garbage"].map(index => `<patternFill patternType="solid"><fgColor indexed="${index}"/><bgColor rgb="FF112233"/></patternFill>`),
    '<patternFill patternType="none"><fgColor indexed="1"/></patternFill>',
    '<patternFill patternType="darkGrid"><fgColor indexed="1"/></patternFill>',
    '<patternFill patternType="solid"><bgColor indexed="1"/></patternFill>'
  ];
  const source = createStoredZipArchive(Object.fromEntries(Object.entries({
    "xl/styles.xml": `<styleSheet><cellXfs>${fills.map((_, i) => `<xf fillId="${i}"/>`).join("")}</cellXfs><fills>${fills.map(fill => `<fill>${fill}</fill>`).join("")}</fills><colors><indexedColors><rgbColor rgb="bad"/><rgbColor rgb="445566"/></indexedColors></colors></styleSheet>`,
    "xl/worksheets/sheet1.xml": `<worksheet><sheetData><row>${fills.map((_, i) => `<c s="${i}" t="inlineStr"><is><t>cell${i}</t></is></c>`).join("")}</row></sheetData></worksheet>`
  }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
  const args = ["--convert-to", "html", "/input.xlsx"], files = new Map([["/input.xlsx", source]]);
  assert.equal(runSofficeCliSync(args, files).exitCode, 0);
  const expected = files.get("/input.html")!;
  const html = new TextDecoder().decode(expected);
  for (const [i, color] of ["445566", "000000", "FFCC99", "123456"].entries())
    assert.ok(html.includes(`<td style="background-color:#${color}">cell${i}</td>`));
  for (let i = 4; i < fills.length; i++) assert.ok(html.includes(`<td>cell${i}</td>`));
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
