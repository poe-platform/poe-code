import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { xlsxMetadata } from "./xlsx-parts.js";

it("resolves indexed and theme HTML font colors consistently through command and SDK", async () => {
  const cases = [
    ['indexed="2"', "FF0000"], ['indexed="4"', "0000FF"],
    ['theme="4"', "5B9BD5"], ['rgb="FFFF0000"', "FF0000"],
    ['theme="1" tint="0.5"', "7F7F7F"],
    ['theme="0"', "FFFFFF"], ['indexed="0"', "123456"],
    ['auto="1"', undefined], ["", undefined]
  ];
  const input = createStoredZipArchive(Object.fromEntries(Object.entries({
    ...xlsxMetadata("Colors"),
    "xl/styles.xml": `<styleSheet><fonts>${cases.map(([color]) => `<font><b/><i/><sz val="12"/><color ${color}/></font>`).join("")}</fonts><cellXfs>${cases.map((_, i) => `<xf fontId="${i}"/>`).join("")}</cellXfs><colors><indexedColors><rgbColor rgb="FF123456"/></indexedColors></colors></styleSheet>`,
    "xl/theme/theme1.xml": '<theme><themeElements><clrScheme><lt1><sysClr val="window" lastClr="FFFFFF"/></lt1><accent1><srgbClr val="5B9BD5"/></accent1></clrScheme></themeElements></theme>',
    "xl/worksheets/sheet1.xml": `<worksheet><sheetData>${cases.map((_, i) => `<row r="${i + 1}"><c r="A${i + 1}" s="${i}" t="inlineStr"><is><t>Color ${i}</t></is></c></row>`).join("")}</sheetData></worksheet>`
  }).map(([path, xml]) => [path, new TextEncoder().encode(xml)])));
  let expected: Uint8Array | undefined;
  for (const route of ["sync", "async", "file", "command"]) {
    const files = new Map([["/input.xlsx", input]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.xlsx", input);
    const args = ["--headless", "--convert-to", "html", "/input.xlsx"];
    const stdout = { async write() {} }, stderr = { async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); } };
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, { filesystem:fs, stdout, stderr }) : await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr });
    assert.equal(result.exitCode, 0);
    const output = ["file", "command"].includes(route) ? await readFuseFile(fs, "/input.html") : files.get("/input.html")!;
    const html = new TextDecoder().decode(output);
    for (const [i, [, color]] of cases.entries()) assert.ok(html.includes(`<td style="font-weight:bold${color ? `;color:#${color}` : ""};font-style:italic;font-size:12pt">Color ${i}</td>`), html);
    if (expected) assert.deepEqual(output, expected, route);
    expected = output;
    assert.deepEqual(["file", "command"].includes(route) ? await readFuseFile(fs, "/input.xlsx") : files.get("/input.xlsx"), input);
  }
});
