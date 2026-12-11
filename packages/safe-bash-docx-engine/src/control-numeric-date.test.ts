import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { DocumentBudget, editDocumentControls, executeDocumentBatch, inspectDocumentControls, readArchive, validateDocumentArchive } from "./index.js";
import { readPackage, xmlStructure } from "../tests/assertions.js";
import { textFixture } from "../tests/fixtures/text.js";

const original = new Uint8Array(readFileSync(new URL("../tests/fixtures/apache-poi-numeric-date/input.docx", import.meta.url)));
const encode = (value: string) => new TextEncoder().encode(value);

for (const route of ["scalar", "batch"] as const) {
  it.each([
    ["2026-01-05", "1/5/2026"],
    ["2026-11-25", "11/25/2026"],
    ["2026-01-15", "1/15/2026"],
    ["2026-12-05", "12/5/2026"],
    ["2024-02-29", "2/29/2024"],
    ["2000-02-29", "2/29/2000"]
  ])(`fills the original numeric Gregorian control via ${route}: %s`, async (date, display) => {
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/input.docx", original);
    const context = { signal: new AbortController().signal, filesystem, encoding: { order: "input", compression: "store" } as const };
    const args = { control: 7, date };
    if (route === "scalar") await editDocumentControls(original, { ...args, output: "/output.docx" }, context);
    else await executeDocumentBatch(original, { version: 1, operations: [{ operation: "controls.set", arguments: args }] }, { output: "/output.docx" }, context);
    const output = await readFuseFile(filesystem, "/output.docx");
    expect(validateDocumentArchive(await readArchive(output, context)).valid).toBe(true);
    const before = await readArchive(original, context), after = readPackage(output);
    expect(after.size).toBe(before.members.length);
    for (const member of before.members) {
      const expected = member.name === "word/document.xml"
        ? encode(new TextDecoder().decode(member.bytes).replace('w:fullDate="2013-04-16T00:00:00Z"', `w:fullDate="${date}T00:00:00Z"`).replace("<w:t>4/16/2013</w:t>", `<w:t xml:space="preserve">${display}</w:t>`))
        : member.bytes;
      if (member.name === "word/document.xml") expect(xmlStructure(after.get(member.name)!)).toEqual(xmlStructure(expected));
      else expect(after.get(member.name), member.name).toEqual(expected);
    }
    expect((await inspectDocumentControls(output, { control: 7 }, context)).items[0]).toMatchObject({ id: "-810328115", value: date + "T00:00:00Z" });
    expect(await readFuseFile(filesystem, "/input.docx")).toEqual(original);
    expect(original).toEqual(new Uint8Array(readFileSync(new URL("../tests/fixtures/apache-poi-numeric-date/input.docx", import.meta.url))));
  });

  it.each([
    { name: "empty date", date: "", code: "usage" },
    { name: "non-leap day", date: "2026-02-29", code: "usage" },
    { name: "non-leap century", date: "1900-02-29", code: "usage" },
    { name: "invalid day", date: "2026-04-31", code: "usage" },
    { name: "invalid month", date: "2026-13-05", code: "usage" },
    { name: "noncanonical date", date: "2026-1-5", code: "usage" },
    { name: "timestamp", date: "2026-01-05T00:00:00Z", code: "usage" },
    { name: "named month", format: "MMMM d, yyyy", code: "unsupported-edit" },
    { name: "different numeric format", format: "d/M/yyyy", code: "unsupported-edit" },
    { name: "other calendar", calendar: "hijri", code: "unsupported-edit" },
    { name: "other language", language: "ar-SA", code: "unsupported-edit" },
    { name: "missing control", code: "missing-selection" },
    { name: "cancelled", code: "cancelled" },
    { name: "output limit", code: "limit-exceeded" },
    { name: "work limit", code: "limit-exceeded" }
  ])(`preserves input and existing output on ${route} rejection: $name`, async scenario => {
    const input = "format" in scenario || "calendar" in scenario || "language" in scenario
      ? await textFixture(`<w:p><w:sdt><w:sdtPr><w:date w:fullDate="2013-04-16T00:00:00Z"><w:dateFormat w:val="${scenario.format ?? "M/d/yyyy"}"/><w:lid w:val="${scenario.language ?? "en-US"}"/><w:calendar w:val="${scenario.calendar ?? "gregorian"}"/></w:date></w:sdtPr><w:sdtContent><w:r><w:t>4/16/2013</w:t></w:r></w:sdtContent></w:sdt></w:p>`)
      : original;
    const before = input.slice(), filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/input.docx", input);
    await writeFuseFile(filesystem, "/output.docx", encode("Existing output"));
    const controller = new AbortController();
    if (scenario.code === "cancelled") controller.abort();
    const context = { signal: controller.signal, filesystem, encoding: { order: "input", compression: "store" } as const,
      budget: new DocumentBudget(scenario.name === "output limit" ? { serializedOutput: 1 } : scenario.name === "work limit" ? { work: 1 } : {}, controller.signal) };
    const args = { control: scenario.name === "missing control" ? 999 : input === original ? 7 : 1, date: scenario.date ?? "2026-01-05" };
    const options = { output: "/output.docx", force: true };
    const result = route === "scalar" ? editDocumentControls(input, { ...args, ...options }, context)
      : executeDocumentBatch(input, { version: 1, operations: [
        { operation: "controls.set", arguments: { control: input === original ? 7 : 1, date: "2026-01-05" } },
        { operation: "controls.set", arguments: args }
      ] }, options, context);
    await expect(result).rejects.toMatchObject({ code: scenario.code });
    expect(await readFuseFile(filesystem, "/input.docx")).toEqual(before);
    expect(await readFuseFile(filesystem, "/output.docx")).toEqual(encode("Existing output"));
    expect(input).toEqual(before);
  });
}
