import { readFileSync } from "node:fs";
import { Volume } from "memfs";
import { expect, it } from "vitest";
import { editDocumentFields, inspectDocumentFields } from "./fields.js";
import { executeDocumentBatch } from "./batch.js";
import { readArchive } from "./archive.js";
import { validateDocumentArchive } from "./validation.js";
import { xmlValue } from "./create-content.js";
import type { DocxOperationArguments } from "./operation-types.js";
import { readPackage } from "../tests/assertions.js";
import { run, textContext, textFixture, w } from "../tests/fixtures/text.js";

// Apache-2.0, Apache POI revision d0aa8ad5e18dbf1e08021267a460bc9ade83a971:
// https://github.com/apache/poi/blob/d0aa8ad5e18dbf1e08021267a460bc9ade83a971/test-data/document/form_footnotes.docx
const form = new Uint8Array(readFileSync(new URL("../tests/fixtures/apache-poi-forms/form_footnotes.docx", import.meta.url)));
const definition = '<w:name w:val="Name"/><w:enabled/><w:calcOnExit w:val="0"/><w:textInput><w:type w:val="regular"/><w:default w:val="Default name"/><w:maxLength w:val="20"/><w:format w:val=""/></w:textInput>';
const field = (data = definition, cache = run("Old"), instruction = " FORMTEXT ") =>
  `<w:r><w:fldChar w:fldCharType="begin"><w:ffData>${data}</w:ffData></w:fldChar></w:r><w:bookmarkStart w:id="0" w:name="Name"/><w:r><w:instrText>${instruction}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:fldChar w:fldCharType="end"/></w:r><w:bookmarkEnd w:id="0"/>`;

it.each(["sdk", "batch"])("fills the public form's first three fields through %s, preserving every other byte", async route => {
  const input = form.slice(), context = { signal: textContext.signal };
  const before = new Map((await readArchive(input, context)).members.map(member => [member.name, member.bytes]));
  const listed = await inspectDocumentFields(input, {}, context);
  expect(listed.items).toHaveLength(69);
  expect(listed.items[0]).toMatchObject({ kind: "FORMTEXT", result: "\u2002".repeat(5) });
  const memory = Volume.fromJSON({ "/output": "" });
  const publication = { ...context, encoding: { order: "input", compression: "store" } as const, stdout: { async write(bytes: Uint8Array) { memory.appendFileSync("/output", bytes); } } };
  const names = ["Ada", "Quinn", "Lovelace"];
  if (route === "batch") {
    await executeDocumentBatch(input, { version: 1, operations: names.map((result, i) => ({ operation: "fields.set", arguments: { field: i + 1, result } })) }, { output: "-" }, publication);
  } else {
    let current = input;
    for (const [i, result] of names.entries()) {
      memory.writeFileSync("/output", "");
      const selected = (await inspectDocumentFields(current, { field: i + 1 }, context)).items[0]!;
      await editDocumentFields(current, { operation: "fields.set", options: { select: selected.location.token, result, output: "-" } }, publication);
      current = new Uint8Array(memory.readFileSync("/output") as Buffer);
    }
  }
  const output = new Uint8Array(memory.readFileSync("/output") as Buffer), after = readPackage(output);
  expect([...after.keys()]).toEqual([...before.keys()]);
  let expected = new TextDecoder().decode(before.get("word/document.xml"));
  for (const name of names) for (let i = 0; i < 5; i++) expected = expected.replace("<w:t>\u2002</w:t>", `<w:t>${i === 0 ? name : ""}</w:t>`);
  for (const [name, bytes] of before) expect(after.get(name), name).toEqual(name === "word/document.xml" ? new TextEncoder().encode(expected) : bytes);
  const changed = await inspectDocumentFields(output, {}, context);
  expect(changed.items.map(item => item.result)).toEqual([...names, ...listed.items.slice(3).map(item => item.result)]);
  expect(validateDocumentArchive(await readArchive(output, context)).valid).toBe(true);
  expect(input).toEqual(form);
});

for (const strict of [false, true]) it.each(["", "Ada", "<&> 海 é 🌊", "  Ada  ", "12345678901234567890"])(
  `sets current text independently from the default; strict=${strict}, value=%j`, async result => {
    const input = await textFixture(`<w:p>${run("Before ")}${field()}${run(" After")}</w:p>`, {}, strict);
    const original = input.slice(), memory = Volume.fromJSON({ "/output": "" });
    await editDocumentFields(input, { operation: "fields.set", options: { field: 1, result, output: "-" } },
      { ...textContext, encoding: { order: "input", compression: "store" }, stdout: { async write(bytes) { memory.appendFileSync("/output", bytes); } } });
    const output = new Uint8Array(memory.readFileSync("/output") as Buffer), after = readPackage(output);
    for (const [name, bytes] of readPackage(input)) {
      const expected = new TextDecoder().decode(bytes).replace("<w:t>Old</w:t>", `<w:t${result.trim() !== result ? ' xml:space="preserve"' : ""}>${xmlValue(result)}</w:t>`);
      expect(after.get(name), name).toEqual(name === "word/document.xml" ? new TextEncoder().encode(expected) : bytes);
    }
    expect((await inspectDocumentFields(output, {}, textContext)).items[0]).toMatchObject({ kind: "FORMTEXT", result });
    expect(input).toEqual(original);
  }
);

it.each(["", '<w:t/>', '<w:t></w:t>'])("fills an empty current cache: %j", async cache => {
  const input = await textFixture(`<w:p>${field(definition, `<w:r>${cache}</w:r>`)}</w:p>`);
  const memory = Volume.fromJSON({ "/output": "" });
  await editDocumentFields(input, { operation: "fields.set", options: { field: 1, result: "Ada", output: "-" } },
    { ...textContext, encoding: { order: "input", compression: "store" }, stdout: { async write(bytes) { memory.appendFileSync("/output", bytes); } } });
  expect((await inspectDocumentFields(new Uint8Array(memory.readFileSync("/output") as Buffer), {}, textContext)).items[0]).toMatchObject({ kind: "FORMTEXT", result: "Ada" });
});

it.each(["", '<w:enabled/>', '<w:enabled w:val="1"/>', '<w:enabled w:val="true"/>', '<w:enabled w:val="on"/>'])("accepts enabled or default-enabled forms: %s", async enabled => {
  const input = await textFixture(`<w:p>${field(definition.replace("<w:enabled/>", enabled).replace('w:val="20"', 'w:val="0"'))}</w:p>`);
  await editDocumentFields(input, { operation: "fields.set", options: { field: 1, result: "x".repeat(30), output: "-" } },
    { ...textContext, encoding: { order: "input", compression: "store" }, stdout: { async write() {} } });
});

const refused: [string, string, DocxOperationArguments<"fields.set">?][] = [
  ["overlength", field(), { result: "x".repeat(21) }],
  ...["0", "false", "off", "invalid"].map(value => [`enabled=${value}`, field(definition.replace("<w:enabled/>", `<w:enabled w:val="${value}"/>`))] as [string, string]),
  ...["-1", "2.5", "invalid", "9007199254740993"].map(value => [`maxLength=${value}`, field(definition.replace('w:val="20"', `w:val="${value}"`))] as [string, string]),
  ...["number", "date", "currentTime", "currentDate", "calculated"].map(value => [`type=${value}`, field(definition.replace('w:val="regular"', `w:val="${value}"`))] as [string, string]),
  ["format", field(definition.replace('<w:format w:val=""/>', '<w:format w:val="Uppercase"/>'))],
  ["malformed calculation flag", field(definition.replace('w:val="0"', 'w:val="invalid"'))],
  ["missing maximum value", field(definition.replace('<w:maxLength w:val="20"/>', '<w:maxLength/>'))],
  ["duplicate enabled", field(definition + "<w:enabled/>")],
  ["missing textInput", field('<w:enabled/>')],
  ["checkbox", field('<w:enabled/><w:checkBox/>')],
  ["macro", field(definition + '<w:entryMacro w:val="Run"/>')],
  ["nested property", field(definition.replace('<w:enabled/>', '<w:enabled><w:t>unsafe</w:t></w:enabled>'))],
  ["nested cache", field(definition, '<w:fldSimple w:instr=" PAGE ">' + run("1") + '</w:fldSimple>')],
  ["nested instruction", field().replace(" FORMTEXT ", ' FORMTEXT </w:instrText></w:r><w:fldSimple w:instr=" PAGE ">' + run("1") + '</w:fldSimple><w:r><w:instrText>')],
  ["nested form", '<w:fldSimple w:instr=" PAGE ">' + field() + '</w:fldSimple>', { field: 2 }],
  ["tracked form", '<w:ins w:id="1" w:author="A">' + field() + '</w:ins>'],
  ["locked field", field().replace('w:fldCharType="begin"', 'w:fldCharType="begin" w:fldLock="1"')],
  ["instruction conversion", field(), { kind: "PAGE" }],
  ["instruction switch", field(definition, run("Old"), " FORMTEXT \\unknown ")],
  ["line break", field(), { result: "A\nB" }],
  ["tab", field(), { result: "A\tB" }],
  ["foreign control", field(definition.replace('<w:enabled/>', '<f:enabled xmlns:f="urn:foreign"/>'))],
  ["non-form metadata", field(definition, run("Old"), " PAGE ")]
];
it.each(refused)("rejects %s without modifying input or existing output", async (_name, content, options) => {
  const input = await textFixture(`<w:p>${content}</w:p>`), original = input.slice();
  const memory = Volume.fromJSON({ "/output": "Existing output" });
  await expect(editDocumentFields(input, { operation: "fields.set", options: { field: 1, result: "Ada", output: "-", ...options } },
    { ...textContext, encoding: { order: "input", compression: "store" }, stdout: { async write(bytes) { memory.appendFileSync("/output", bytes); } } }))
    .rejects.toMatchObject({ code: "unsupported-edit" });
  expect(memory.readFileSync("/output", "utf8")).toBe("Existing output");
  expect(input).toEqual(original);
});

it("retains document protection and refuses protected form filling", async () => {
  const input = await textFixture(`<w:p>${field()}</w:p>`, { settings: { kind: "settings", xml: `<w:settings xmlns:w="${w}"><w:documentProtection w:edit="forms" w:enforcement="1"/></w:settings>` } });
  const memory = Volume.fromJSON({ "/output": "Existing output" }), original = input.slice();
  await expect(editDocumentFields(input, { operation: "fields.set", options: { field: 1, result: "Ada", output: "-" } },
    { ...textContext, encoding: { order: "input", compression: "store" }, stdout: { async write(bytes) { memory.appendFileSync("/output", bytes); } } })).rejects.toMatchObject({ code: "unsupported-edit" });
  expect(input).toEqual(original);
  expect(memory.readFileSync("/output", "utf8")).toBe("Existing output");
});

it("does not publish earlier batch edits when a later form value exceeds its limit", async () => {
  const input = await textFixture(`<w:p>${field()}</w:p>`), original = input.slice();
  const memory = Volume.fromJSON({ "/output": "Existing output" });
  await expect(executeDocumentBatch(input, { version: 1, operations: [
    { operation: "fields.set", arguments: { field: 1, result: "Ada" } },
    { operation: "fields.set", arguments: { field: 1, result: "x".repeat(21) } }
  ] }, { output: "-" }, { ...textContext, encoding: { order: "input", compression: "store" },
    stdout: { async write(bytes) { memory.appendFileSync("/output", bytes); } } })).rejects.toMatchObject({ code: "unsupported-edit" });
  expect(input).toEqual(original);
  expect(memory.readFileSync("/output", "utf8")).toBe("Existing output");
});
