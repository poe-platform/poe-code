import { readFile } from "node:fs/promises";
import { expect, it, vi } from "vitest";
import { Volume } from "memfs";
import { editDocumentFields, inspectDocumentFields } from "./fields.js";
import { readDocumentArchive } from "./admission.js";
import { executeDocumentBatch } from "./batch.js";
import type { DocxOperationArguments } from "./operation-types.js";
import { textContext, textFixture, run, w, r } from "../tests/fixtures/text.js";

const metadata = '<w:ffData><w:name w:val="Check1"/><w:enabled/><w:calcOnExit w:val="0"/><w:checkBox><w:sizeAuto/><w:default w:val="0"/></w:checkBox></w:ffData>';
const field = (data = metadata) => `<w:r><w:fldChar w:fldCharType="begin">${data}</w:fldChar></w:r><w:r><w:instrText xml:space="preserve"> FORMCHECKBOX </w:instrText></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`;
function capture() {
  const volume = Volume.fromJSON({ "/out": "" });
  const write = vi.fn(async (bytes: Uint8Array) => { volume.appendFileSync("/out", bytes); });
  return { bytes: () => new Uint8Array(volume.readFileSync("/out") as Buffer), write, context: { ...textContext, encoding: { order: "input" as const, compression: "store" as const }, stdout: { write } } };
}
async function edit(input: Uint8Array, options: DocxOperationArguments<"fields.set">) {
  const sink = capture();
  const data = await editDocumentFields(input, { operation: "fields.set", options: { ...options, output: "-" } }, sink.context);
  return { data, bytes: sink.bytes() };
}
async function xml(input: Uint8Array, part = "word/document.xml") {
  return new TextDecoder().decode((await readDocumentArchive(input, textContext)).members.find(m => m.name === part)!.bytes);
}

it("checks only the first Apache POI form checkbox, preserving every other package member and XML token", async () => {
  const input = new Uint8Array(await readFile(new URL("../tests/fixtures/legacy-checkboxes/checkboxes.docx", import.meta.url)));
  const original = input.slice();
  const before = await inspectDocumentFields(input, { scope: "all-stories" }, textContext);
  expect(before.items).toHaveLength(9);
  expect(before.items[0]).toMatchObject({ kind: "FORMCHECKBOX", checked: false });
  const result = await edit(input, { field: 1, checked: true });
  expect(input).toEqual(original);
  const source = await readDocumentArchive(input, textContext), output = await readDocumentArchive(result.bytes, textContext);
  expect(output.members.map(m => m.name)).toEqual(source.members.map(m => m.name));
  for (const member of source.members) {
    const actual = output.members.find(m => m.name === member.name)!.bytes;
    if (member.name === "word/document.xml") {
      expect(new TextDecoder().decode(actual)).toBe(new TextDecoder().decode(member.bytes).replace('</w:checkBox>', `<w:checked xmlns:w="${w}" w:val="true"/></w:checkBox>`));
    } else expect(actual).toEqual(member.bytes);
  }
  const after = await inspectDocumentFields(result.bytes, { scope: "all-stories" }, textContext);
  expect(after.items.map(item => item.checked)).toEqual([true, ...before.items.slice(1).map(item => item.checked)]);
  expect(result.data.changes).toHaveLength(1);
  const unchecked = await edit(result.bytes, { field: 1, checked: false });
  expect(await xml(unchecked.bytes)).toBe((await xml(result.bytes)).replace('w:val="true"', 'w:val="false"'));
  expect((await inspectDocumentFields(unchecked.bytes, {}, textContext)).items[0]?.checked).toBe(false);
});

it.each([false, true])("uses explicit checked state before default and preserves strict=%s XML", async strict => {
  const data = metadata.replace('w:val="0"/></w:checkBox>', 'w:val="1"/><w:checked w:val="false"/></w:checkBox>');
  const input = await textFixture(`<w:p>${field(data)}${run("Unchecked 海")}</w:p>`, {}, strict);
  expect((await inspectDocumentFields(input, {}, textContext)).items[0]?.checked).toBe(false);
  const result = await edit(input, { field: 1, checked: true });
  expect(await xml(result.bytes)).toBe((await xml(input)).replace('w:checked w:val="false"', 'w:checked w:val="true"'));
  expect((await edit(result.bytes, { field: 1, checked: true })).data.changed).toBe(false);
});

it.each([
  ["", "", false],
  ['<w:default/>', "", true],
  ['<w:default w:val="on"/>', '<w:checked w:val="off"/>', false],
  ['<w:default w:val="false"/>', '<w:checked/>', true]
])("reads on/off defaults and current overrides (%s, %s)", async (defaultXml, checkedXml, checked) => {
  const input = await textFixture(`<w:p>${field(metadata.replace('<w:default w:val="0"/>', String(defaultXml) + String(checkedXml)))}</w:p>`);
  expect((await inspectDocumentFields(input, {}, textContext)).items[0]?.checked).toBe(checked);
});

it("refuses a checkbox nested inside another field", async () => {
  const input = await textFixture(`<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> REF Harbor </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${field()}<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>`);
  await expect(edit(input, { field: 2, checked: true })).rejects.toMatchObject({ code: "unsupported-edit" });
});

it("resolves ordered checkbox edits and reads against the staged state", async () => {
  const input = await textFixture(`<w:p>${field()}${run("Label")}</w:p>`), sink = capture();
  const result = await executeDocumentBatch(input, { version: 1, operations: [
    { operation: "fields.set", arguments: { field: 1, checked: true } },
    { operation: "fields.list", arguments: {} },
    { operation: "fields.set", arguments: { field: 1, checked: false } },
    { operation: "fields.list", arguments: {} }
  ] }, { output: "-" }, sink.context);
  expect(result.results[1]?.data).toMatchObject({ items: [{ checked: true }] });
  expect(result.results[3]?.data).toMatchObject({ items: [{ checked: false }] });
  expect(sink.write).toHaveBeenCalledTimes(1);
  expect(await xml(sink.bytes())).toContain(metadata.replace('</w:checkBox>', `<w:checked xmlns:w="${w}" w:val="false"/></w:checkBox>`));
});

it("uses explicit header scope and location tokens", async () => {
  const input = await textFixture(`<w:p>${field()}</w:p><w:sectPr><w:headerReference w:type="default" r:id="header"/></w:sectPr>`, {
    header: { kind: "header", xml: `<w:hdr xmlns:w="${w}" xmlns:r="${r}"><w:p>${field()}</w:p></w:hdr>` }
  });
  const selected = (await inspectDocumentFields(input, { scope: "headers" }, textContext)).items[0]!;
  const result = await edit(input, { select: selected.location.token, checked: true });
  expect(await xml(result.bytes)).toBe(await xml(input));
  expect((await inspectDocumentFields(result.bytes, { scope: "headers" }, textContext)).items[0]?.checked).toBe(true);
});

it.each([
  metadata.replace('<w:enabled/>', '<w:enabled w:val="0"/>'),
  metadata.replace('<w:enabled/>', '<w:enabled w:val="maybe"/>'),
  metadata.replace('<w:enabled/>', '<w:enabled/><w:enabled/>'),
  metadata.replace('<w:default w:val="0"/>', '<w:default w:val="bad"/>'),
  metadata.replace('</w:checkBox>', '<w:checked/><w:checked/></w:checkBox>'),
  metadata.replace('<w:sizeAuto/>', '<w:sizeAuto/><w:size w:val="20"/>'),
  metadata.replace('<w:sizeAuto/>', ''),
  metadata.replace('</w:ffData>', '<w:textInput/></w:ffData>'),
  metadata.replace('<w:default w:val="0"/>', '<w:default w:val="0" unexpected="true"/>'),
  metadata.replace('<w:default w:val="0"/>', '<w:default w:val="0">bad</w:default>'),
  metadata.replace('<w:sizeAuto/>', '<w:checked/>'),
  metadata + metadata,
  ""
])("rejects invalid or disabled affected form metadata atomically: %s", async data => {
  const input = await textFixture(`<w:p>${field()}${field(data)}</w:p>`), sink = capture();
  await expect(editDocumentFields(input, { operation: "fields.set", options: { all: true, checked: true, output: "-" } }, sink.context)).rejects.toMatchObject({ code: "unsupported-edit" });
  expect(sink.write).not.toHaveBeenCalled();
});

it.each([
  '<w:fldSimple w:instr=" FORMCHECKBOX "/>',
  field().replace(' FORMCHECKBOX ', ' PAGE '),
  field().replace(' FORMCHECKBOX ', ' FORMCHECKBOX unexpected '),
  `<w:sdt><w:sdtContent>${field()}</w:sdtContent></w:sdt>`,
  field().replace('<w:r><w:fldChar w:fldCharType="end"/>', '<w:r><w:drawing/><w:fldChar w:fldCharType="end"/>'),
  field().replace('<w:r><w:fldChar w:fldCharType="end"/>', '<w:ins w:id="1" w:author="Reviewer" w:date="2026-12-11T00:00:00Z"><w:r><w:t>Tracked</w:t></w:r></w:ins><w:r><w:fldChar w:fldCharType="end"/>'),
  field().replace('w:fldCharType="begin"', 'w:fldCharType="begin" w:fldLock="true"')
])("refuses unsupported checkbox field carriers: %s", async body => {
  await expect(edit(await textFixture(`<w:p>${body}</w:p>`), { field: 1, checked: true })).rejects.toMatchObject({ code: "unsupported-edit" });
});

it("preserves all output on later batch failure and respects cancellation and limits", async () => {
  const input = await textFixture(`<w:p>${field()}${field(metadata.replace('<w:enabled/>', '<w:enabled w:val="0"/>'))}</w:p>`);
  const sink = capture();
  await expect(executeDocumentBatch(input, { version: 1, operations: [
    { operation: "fields.set", arguments: { field: 1, checked: true } },
    { operation: "fields.set", arguments: { field: 2, checked: false } }
  ] }, { output: "-" }, sink.context)).rejects.toMatchObject({ code: "unsupported-edit", operationIndex: 1 });
  const request = { operation: "fields.set" as const, options: { field: 1, checked: true, output: "-" } };
  await expect(editDocumentFields(input, request, { ...sink.context, signal: AbortSignal.abort() })).rejects.toMatchObject({ code: "cancelled" });
  await expect(editDocumentFields(input, { ...request, options: { ...request.options, limit: [{ name: "insertedNodes", value: 0 }] } }, sink.context)).rejects.toMatchObject({ code: "limit-exceeded" });
  expect(sink.write).not.toHaveBeenCalled();
});
