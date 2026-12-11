import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "../../packages/safe-bash-command-ssconvert/src/command.js";
import { createStoredZipArchive, readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import type { CapabilityContext } from "../../packages/safe-bash-command-ssconvert/src/contracts.js";
import { defaultSsconvertLimits } from "../../packages/safe-bash-command-ssconvert/src/engine.js";
import { parseA1 } from "../../packages/safe-bash-command-ssconvert/src/workbook.js";
import { readXlsx } from "../../packages/xlsx-ast/src/xlsx.js";
import { readGnumeric, writeGnumeric } from "../../packages/safe-bash-command-ssconvert/src/codecs/gnumeric.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" } };
const ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const pkg = "http://schemas.openxmlformats.org/package/2006/relationships";
const attrs = (node: XmlElement) => Object.fromEntries(node.attributes.map(a => [a.localName, a.value]));
function fixture(rules: string): Uint8Array {
  const parts = {
    "_rels/.rels": `<Relationships xmlns="${pkg}"><Relationship Id="w" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `<workbook xmlns="${ns}" xmlns:r="${rel}"><sheets><sheet name="Input" sheetId="1" r:id="s1"/><sheet name="Other" sheetId="2" r:id="s2"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships xmlns="${pkg}"><Relationship Id="s1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="s2" Type="${rel}/worksheet" Target="worksheets/sheet2.xml"/></Relationships>`,
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="${ns}"><sheetData><row r="2"><c r="A2" t="inlineStr"><is><t>North</t></is></c><c r="B2"><v>3</v></c></row></sheetData>${rules}</worksheet>`,
    "xl/worksheets/sheet2.xml": `<worksheet xmlns="${ns}"><sheetData/></worksheet>`
  };
  return createStoredZipArchive(Object.fromEntries(Object.entries(parts).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
}
function covered(rules: XmlElement[]): string[] {
  const result: string[] = [];
  for (const rule of rules) for (const range of attrs(rule).sqref!.split(" ")) {
    const [start, end = start] = range.split(":"), a = parseA1(start!), b = parseA1(end!);
    for (let row = a.row; row <= b.row; row++) for (let column = a.column; column <= b.column; column++) result.push(`${row}:${column}`);
  }
  return result.sort();
}

it.each([false, true])("preserves list and whole validations, flags, messages and ranges through Gnumeric (edit=%s)", async edited => {
  const rules = `<dataValidations count="2"><dataValidation type="list" sqref="A2:A20" allowBlank="0" showErrorMessage="0" showInputMessage="0" showDropDown="1" errorStyle="warning" errorTitle="Bad choice" error="Pick North or South" promptTitle="Region" prompt="Choose a region"><formula1>"North,South"</formula1></dataValidation><dataValidation type="whole" operator="between" sqref="B2:B20" allowBlank="1" showErrorMessage="1" showInputMessage="1" errorStyle="stop" errorTitle="Bad number" error="Use 1–100" promptTitle="Number" prompt="Enter a number"><formula1>1</formula1><formula2>100</formula2></dataValidation></dataValidations>`;
  const fs = createMemoryFuseFileSystem();
  const cleanups: (() => void | Promise<void>)[] = [];
  const convert = async (args: string[]) => {
    const errors: string[] = [];
    const result = await createSsconvertCommand().execute({
      command: "ssconvert", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: context.signal,
      stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
  };
  try {
    await writeFuseFile(fs, "/input.xlsx", fixture(rules));
    await convert(["-T", "Gnumeric_XmlIO:sax:0", "input.xlsx", "intermediate.gnumeric"]);
    const intermediate = await readFuseFile(fs, "/intermediate.gnumeric");
    expect(new TextDecoder().decode(intermediate)).toContain("gnm:Validation");
    const book = await readGnumeric(intermediate, context);
    await writeFuseFile(fs, "/selected.gnumeric", await writeGnumeric({ ...book, activeSheet: book.sheets[1]!.id }, [], context));
    await convert([...(edited ? ["--set", "Input!D4=42"] : []), "selected.gnumeric", "output.xlsx"]);
    const output = await readFuseFile(fs, "/output.xlsx");
    const parts = readZipArchiveEntries(output);
    const sheet = parseXml(new TextDecoder().decode(parts.get("xl/worksheets/sheet1.xml")!));
    const saved = sheet.children.filter(n => n.localName === "dataValidations").flatMap(n => n.children);
    for (const original of parseXml(rules).children) {
      const expected = attrs(original), actual = saved.filter(n => attrs(n).type === expected.type);
      expect(covered(actual)).toEqual(covered([original]));
      for (const rule of actual) {
        const values = attrs(rule);
        for (const field of ["allowBlank", "showErrorMessage", "showInputMessage", "showDropDown"]) expect(values[field] ?? "0").toBe(expected[field] ?? "0");
        for (const field of ["errorTitle", "error", "promptTitle", "prompt"]) expect(values[field]).toBe(expected[field]);
        expect(values.errorStyle ?? "stop").toBe(expected.errorStyle);
        expect(values.operator ?? "between").toBe(expected.operator ?? "between");
        expect(rule.children.map(n => [n.localName, n.text])).toEqual(original.children.map(n => [n.localName, n.text]));
      }
    }
    const reopened = await readXlsx(output, context);
    expect(reopened.activeSheet).toBe(reopened.sheets[1]!.id);
    if (edited) expect(reopened.sheets[0]!.cells.find(c => c.row === 3 && c.column === 3)?.value).toEqual({ kind: "number", value: 42 });
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});
