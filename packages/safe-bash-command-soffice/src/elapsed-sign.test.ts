import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const cases: [number, string, string][] = [
  [-0.085462962962963, 's:m" @ hour "[hh]', '-4:3 @ hour 02'],
  [-0.085462962962963, 's" secs and "[m]" mins"', '-4 secs and 123 mins'],
  [-0.085462962962963, '"It was "[h]" [yes, "h"] hours and "mm:ss', '-It was 2 [yes, 2] hours and 03:04'],
  [-3.14159, 's:m" @ hour "[hh]', '-53:23 @ hour 75'],
  [-3.14159, 's" secs and "[m]" mins"', '-53 secs and 4523 mins'],
  [-3.14159, '"It was "[h]" [yes, "h"] hours and "mm:ss', '-It was 75 [yes, 75] hours and 23:53'],
  [0.085462962962963, 's:m" @ hour "[hh]', '4:3 @ hour 02'],
  [0, '"Time "[h]:mm:ss', 'Time 0:00:00'],
  [-0.085462962962963, '[h]:mm:ss', '-2:03:04'],
  [-0.085462962962963, '[m]:ss', '-123:04'],
  [-0.085462962962963, '[s]', '-7384'],
  [-1, '[h];"-Time "[h]', '-Time 24'],
  [-1, '[h];"("[h]")"', '(24)'],
  [-1, '[<0]"-Time "[h];[h]', '-Time 24'],
  [-0.000000001, '"Time "[s]', 'Time 0'],
  [-0.25 / 86400, '"Time "[s].000', 'Time 0.250'],
  [-1.9996 / 86400, '"Time "[s].000', '-Time 2.000'],
  [-1, 'yyyy-mm-dd', '1899-12-30']
];
const encode = (text: string) => new TextEncoder().encode(text);
const rows = cases.map(([value, pattern], index) => {
  const formula = `TEXT(${value},"${pattern.replaceAll('"', '""')}")`.replaceAll("&", "&amp;").replaceAll("<", "&lt;");
  return `<row r="${index + 1}"><c r="A${index + 1}" t="str"><f>${formula}</f></c></row>`;
}).join("");
const input = createStoredZipArchive({
  "xl/worksheets/sheet1.xml": encode(`<worksheet><sheetData>${rows}</sheetData></worksheet>`)
});
const expected = cases.map(([, , text]) => text.includes(",") ? `"${text}"` : text).join("\n") + "\n";

for (const route of ["command", "async", "sync"]) it(`${route} recalculates elapsed TEXT signs in XLSX CSV exports`, async () => {
  const args = ["--headless", "--convert-to", "csv", "/input.xlsx"];
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.xlsx", input]]);
  await writeFuseFile(fs, "/input.xlsx", input);
  const result = await (route === "command" ? createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write() {} }
  }) : (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files));
  assert.equal(result.exitCode, 0);
  const output = route === "command" ? await readFuseFile(fs, "/input.csv") : files.get("/input.csv")!;
  assert.equal(new TextDecoder().decode(output), expected);
});
