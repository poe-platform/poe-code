import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { Volume } from "memfs";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import { DocumentBudget, editDocumentProperties, editDocumentTables, inspectDocumentControls, inspectDocumentProperties, readArchive, validateDocumentArchive } from "./index.js";
import { textContext, textFixture } from "../tests/fixtures/text.js";

const cell = (props = "", content = "<w:p/>") => `<w:tc><w:tcPr>${props}</w:tcPr>${content}</w:tc>`;
const control = (content: string) => `<w:sdt><w:sdtPr/><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
const table = (rows: string, columns = 1) => `<w:tbl><w:tblGrid>${"<w:gridCol/>".repeat(columns)}</w:tblGrid>${rows}</w:tbl>`;
const row = (content: string) => `<w:tr>${content}</w:tr>`;
const context = { ...textContext, limits: { ...textContext.limits, maxEntryBytes: 1024 * 1024, maxTotalBytes: 2 * 1024 * 1024, maxMembers: 100, maxExtraBytes: 65536 } };

for (const strict of [false, true]) {
  it.each([
    ["mixed cells", table(row(cell() + control(cell()) + cell()), 3)],
    ["only wrapped cells", table(row(control(cell())) + row(control(cell())))],
    ["nested controls", table(row(control(control(cell()))))],
    ["custom XML cell wrapper", table(row(`<w:customXml><w:customXmlPr/>${control(cell())}</w:customXml>`))],
    ["multiple wrapped cells", table(row(control(cell() + cell())), 2)],
    ["span and merge continuity", table(row(cell() + control(cell('<w:gridSpan w:val="2"/><w:vMerge w:val="restart"/>'))) + row(cell() + cell('<w:gridSpan w:val="2"/><w:vMerge/>')), 3)],
    ["wrapped continuation", table(row(cell('<w:vMerge w:val="restart"/>') + cell()) + row(control(cell('<w:vMerge/>')) + cell()), 2)],
    ["omitted slots", table(row('<w:trPr><w:gridBefore w:val="1"/><w:gridAfter w:val="1"/></w:trPr>' + control(cell())), 3)],
    ["nested table", table(row(control(cell("", table(row(cell() + cell()), 2) + "<w:p/>"))))],
    ["trivia", table(row(control('<!--keep--><?keep value?>\n' + cell())))],
    ["active compatibility branch", table(row(control('<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice Requires="w">' + cell() + '</mc:Choice><mc:Fallback>' + cell() + cell() + '</mc:Fallback></mc:AlternateContent>')))]
  ])(`validates %s without changing wrappers; strict=${strict}`, async (_name, body) => {
    const input = await textFixture(body!, {}, strict), before = input.slice();
    const report = validateDocumentArchive(await readArchive(input, context));
    expect(report.diagnostics).toEqual([]);
    expect(report.valid).toBe(true);
    expect(input).toEqual(before);
  });

  it.each([
    ["missing content", '<w:sdt><w:sdtPr/></w:sdt>' + cell()],
    ["duplicate content", `<w:sdt><w:sdtContent>${cell()}</w:sdtContent><w:sdtContent>${cell()}</w:sdtContent></w:sdt>`],
    ["misplaced direct cell", `<w:sdt>${cell()}<w:sdtContent>${cell()}</w:sdtContent></w:sdt>`],
    ["non-cell content", control("<w:p/>") + cell()],
    ["hidden nested cell", control(table(row(cell()))) + cell()],
    ["text in content", control("invalid" + cell())],
    ["duplicate properties", `<w:sdt><w:sdtPr/><w:sdtPr/><w:sdtContent>${cell()}</w:sdtContent></w:sdt>`],
    ["wrong namespace", '<x:sdt xmlns:x="urn:other"><x:sdtContent>' + cell() + '</x:sdtContent></x:sdt>'],
    ["too many cells", cell() + control(cell())],
    ["too few cells", ""],
    ["invalid span", control(cell('<w:gridSpan w:val="0"/>'))],
    ["orphan merge", control(cell('<w:vMerge/>'))],
    ["ordinary extra cells", cell() + cell()],
    ["ordinary invalid span", cell('<w:gridSpan w:val="2"/>')],
    ["omission overflow", '<w:trPr><w:gridBefore w:val="1"/></w:trPr>' + control(cell())]
  ])(`rejects %s; strict=${strict}`, async (_name, cells) => {
    const report = validateDocumentArchive(await readArchive(await textFixture(table(row(cells!)), {}, strict), context));
    expect(report.valid).toBe(false);
    expect(report.diagnostics).toContainEqual(expect.objectContaining({ code: "table-grid" }));
  });
}

it.each(["Bug54849", "Bug54771a", "Bug54771b"])("inspects and updates the unmodified Apache POI %s form without rewriting controls or bindings", async name => {
  const input = new Uint8Array(readFileSync(new URL(`../tests/fixtures/apache-poi-cell-controls/${name}.docx`, import.meta.url))), original = input.slice();
  const report = validateDocumentArchive(await readArchive(input, context));
  expect(report.diagnostics).toEqual([]);
  const controls = await inspectDocumentControls(input, {}, context);
  expect(controls.items.length).toBeGreaterThan(0);
  const memory = Volume.fromJSON({ "/output": "" });
  await editDocumentProperties(input, { operation: "properties.set", name: "title", value: "Reviewed", output: "-" }, {
    ...context, encoding: { order: "input", compression: "store" },
    limits: { ...context.limits, maxArchiveBytes: 2 * 1024 * 1024 },
    stdout: { async write(bytes) { memory.appendFileSync("/output", bytes); } }
  });
  const output = new Uint8Array(memory.readFileSync("/output") as Buffer);
  const outputContext = { ...context, limits: { ...context.limits, maxArchiveBytes: 2 * 1024 * 1024 } };
  const before = new Map((await readArchive(input, context)).members.map(member => [member.name, member.bytes]));
  const after = new Map((await readArchive(output, outputContext)).members.map(member => [member.name, member.bytes]));
  expect([...after.keys()].sort()).toEqual([...before.keys()].sort());
  for (const [part, bytes] of before) if (part !== "docProps/core.xml") expect(after.get(part), part).toEqual(bytes);
  expect((await inspectDocumentProperties(output, { name: "title" }, outputContext)).items[0]?.properties[0]?.value).toBe("Reviewed");
  const savedControls = await inspectDocumentControls(output, {}, outputContext);
  const details = (items: typeof controls.items) => items.map(({ location, ...control }) => ({ ...control, positions: location.positions }));
  expect(details(savedControls.items)).toEqual(details(controls.items));
  expect(input).toEqual(original);
});

it("keeps destructive table edits and failed publication from touching the source or output", async () => {
  const input = await textFixture(table(row(control(cell()) + cell()), 2)), before = input.slice();
  const memory = Volume.fromJSON({ "/output": "existing output" });
  const publication = { ...context, encoding: { order: "input", compression: "store" } as const, stdout: { async write(bytes: Uint8Array) { memory.appendFileSync("/output", bytes); } } };
  for (const operation of ["tables.rows.add", "tables.rows.remove", "tables.columns.remove"] as const) {
    await expect(editDocumentTables(input, { operation, options: { table: 1, index: 1, output: "-" } }, publication)).rejects.toMatchObject({ code: "unsupported-edit" });
  }
  for (const failure of ["budget", "cancelled"] as const) {
    const controller = new AbortController();
    if (failure === "cancelled") controller.abort();
    await expect(editDocumentProperties(input, { operation: "properties.set", name: "title", value: "Reviewed", output: "-" }, {
      ...publication, signal: controller.signal, budget: new DocumentBudget(failure === "budget" ? { work: 1 } : {}, controller.signal)
    })).rejects.toMatchObject({ code: failure === "budget" ? "limit-exceeded" : "cancelled" });
  }
  expect(memory.readFileSync("/output", "utf8")).toBe("existing output");
  expect(input).toEqual(before);
});

it.each([
  ["span", table(row(control(cell('<w:gridSpan w:val="2"/><w:vMerge w:val="restart"/>'))) + row(control(cell('<w:vMerge/>')) + cell()), 2)],
  ["column", table(row(control(cell('<w:vMerge w:val="restart"/>')) + cell()) + row(cell() + control(cell('<w:vMerge/>'))), 2)],
  ["nested grid", table(row(control(cell("", table(row(cell()), 2) + "<w:p/>"))))]
])("rejects mismatched %s inside wrapped cells", async (_name, body) => {
  const report = validateDocumentArchive(await readArchive(await textFixture(body!), context));
  expect(report.valid).toBe(false);
  expect(report.diagnostics).toContainEqual(expect.objectContaining({ code: "table-grid" }));
});

it("traverses deeply nested cell controls within admitted node and work limits", async () => {
  let wrapped = cell();
  for (let i = 0; i < 256; i++) wrapped = control(wrapped);
  const archive = await readArchive(await textFixture(table(row(wrapped))), context);
  const measured = new DocumentBudget();
  expect(validateDocumentArchive(archive, {}, measured).valid).toBe(true);
  expect(() => validateDocumentArchive(archive, {}, new DocumentBudget({ work: measured.usage.work - 1 }))).toThrow(expect.objectContaining({ code: "limit-exceeded" }));
  expect(() => validateDocumentArchive(archive, { maxNodes: 100 })).toThrow(expect.objectContaining({ code: "limit-exceeded" }));
});

it("atomically publishes metadata and preserves existing files on refused, invalid, limited or cancelled edits", async () => {
  const input = await textFixture(table(row(control(cell()) + cell()), 2)), filesystem = createMemoryFuseFileSystem();
  await writeFuseFile(filesystem, "/input", input);
  await writeFuseFile(filesystem, "/output", new TextEncoder().encode("existing output"));
  const identity = { path: "/input", stat: await statFusePath(filesystem, "/input") };
  const options = { operation: "properties.set", name: "title", value: "Reviewed", input: identity, output: "/output", force: true } as const;
  const publication = { ...context, filesystem, encoding: { order: "input", compression: "store" } as const };
  await editDocumentProperties(input, options, publication);
  const output = await readFuseFile(filesystem, "/output");
  expect((await inspectDocumentProperties(output, { name: "title" }, context)).items[0]?.properties[0]?.value).toBe("Reviewed");
  await expect(editDocumentTables(input, { operation: "tables.columns.remove", input: identity, options: { table: 1, index: 1, output: "/output", force: true } }, publication)).rejects.toMatchObject({ code: "unsupported-edit" });
  expect(await readFuseFile(filesystem, "/output")).toEqual(output);
  const invalid = await textFixture(table(row(cell() + control(cell()))));
  await expect(editDocumentProperties(invalid, options, publication)).rejects.toMatchObject({ code: "invalid-package" });
  expect(await readFuseFile(filesystem, "/output")).toEqual(output);
  await expect(editDocumentProperties(input, options, { ...publication, budget: new DocumentBudget({ work: 1 }) })).rejects.toMatchObject({ code: "limit-exceeded" });
  expect(await readFuseFile(filesystem, "/output")).toEqual(output);
  const controller = new AbortController(); controller.abort();
  await expect(editDocumentProperties(input, options, { ...publication, signal: controller.signal })).rejects.toMatchObject({ code: "cancelled" });
  expect(await readFuseFile(filesystem, "/output")).toEqual(output);
  expect(await readFuseFile(filesystem, "/input")).toEqual(input);
  expect((await readFuseDirectory(filesystem, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["input", "output"]);
});
