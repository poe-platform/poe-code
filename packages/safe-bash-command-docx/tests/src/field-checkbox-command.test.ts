import { Ajv2020 } from "ajv/dist/2020.js";
import type { DocxSchemaData } from "../../src/discovery.js";
import { expect, expectTypeOf, it, vi } from "vitest";
import { Volume } from "memfs";
import * as docx from "../../src/sdk.js";
import { textContext, textFixture, run } from "../engine-fixtures/fixtures/text.js";
import { streamingFixture } from "../fixtures/streaming-filesystem.js";

const field = (enabled = true) => `<w:r><w:fldChar w:fldCharType="begin"><w:ffData><w:name w:val="Check1"/><w:enabled w:val="${enabled}"/><w:checkBox><w:sizeAuto/><w:default w:val="1"/></w:checkBox></w:ffData></w:fldChar></w:r><w:r><w:instrText> FORMCHECKBOX </w:instrText></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`;
async function command(input: Uint8Array, args: string[]) {
  const volume = Volume.fromJSON({ "/input.docx": Buffer.from(input), "/result.docx": "Existing report", "/stdout": "", "/stderr": "" });
  const publish = vi.fn(async () => { throw new Error("Failed operations cannot publish files"); });
  const result = await docx.createDocxInspectionCommandEngine({ limits: textContext.limits }).execute({
    args: args.map(s => new TextEncoder().encode(s)), cwd: "/", signal: textContext.signal,
    filesystem: { ...streamingFixture(async function* (path) { yield new Uint8Array(volume.readFileSync(path) as Buffer); }), publish },
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(bytes) { volume.appendFileSync("/stdout", bytes); } },
    stderr: { async write(bytes) { volume.appendFileSync("/stderr", bytes); } }
  });
  expect(volume.readFileSync("/input.docx")).toEqual(Buffer.from(input));
  expect(volume.readFileSync("/result.docx", "utf8")).toBe("Existing report");
  return { ...result, stdout: new Uint8Array(volume.readFileSync("/stdout") as Buffer), stderr: volume.readFileSync("/stderr", "utf8") as string, publish };
}

it.each([false, true])("supports explicit --checked %s with SDK inspection and binary output", async checked => {
  const input = await textFixture(`<w:p>${field()}${run("Label 海")}</w:p>`);
  const result = await command(input, ["fields", "set", "input.docx", "--field", "1", "--checked", String(checked), "--output", "-"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect((await docx.inspectDocumentFields(result.stdout, {}, textContext)).items[0]).toMatchObject({ checked });
  const listing = await command(result.stdout, ["fields", "list", "input.docx", "--json"]);
  const envelope = JSON.parse(new TextDecoder().decode(listing.stdout));
  expect(envelope).toMatchObject({ data: { items: [{ checked }] } });
  const schema = docx.getDocxDiscovery(docx.parseDocxArguments(["schema", "fields", "list"].map(s => new TextEncoder().encode(s))))!.data as DocxSchemaData;
  const validate = new Ajv2020({ strict: false }).compile(schema.operations.find(operation => operation.id === "fields.list")!.result);
  expect(validate(envelope), JSON.stringify(validate.errors)).toBe(true);
});

it("supports checked state through ordered CLI batches", async () => {
  const input = await textFixture(`<w:p>${field()}</w:p>`);
  const result = await command(input, ["batch", "input.docx", "--ops-json", JSON.stringify({ version: 1, operations: [
    { operation: "fields.set", arguments: { field: 1, checked: true } },
    { operation: "fields.set", arguments: { field: 1, checked: false } }
  ] }), "--output", "-"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect((await docx.inspectDocumentFields(result.stdout, {}, textContext)).items[0]?.checked).toBe(false);
});

it.each([false, true])("keeps existing output and source on disabled checkbox failure (batch=%s)", async batch => {
  const input = await textFixture(`<w:p>${field()}${field(false)}</w:p>`);
  const args = batch ? ["batch", "input.docx", "--ops-json", JSON.stringify({ version: 1, operations: [
    { operation: "fields.set", arguments: { field: 1, checked: true } },
    { operation: "fields.set", arguments: { field: 2, checked: false } }
  ] })] : ["fields", "set", "input.docx", "--all", "--checked", "false"];
  const result = await command(input, [...args, "--output", "result.docx", "--force", "--json"]);
  expect(result.exitCode).toBe(1);
  expect(JSON.parse(new TextDecoder().decode(result.stdout))).toMatchObject({ ok: false, affected: 0, errors: [{ code: "unsupported-edit" }] });
  expect(result.publish).not.toHaveBeenCalled();
});

it("keeps SDT ordinals distinct and rejects ambiguous field selection", async () => {
  const input = await textFixture(`<w:p>${field()}${field()}</w:p>`);
  for (const args of [
    ["controls", "set", "input.docx", "--control", "1", "--checked", "true"],
    ["fields", "set", "input.docx", "--checked", "true"]
  ]) {
    const result = await command(input, [...args, "--output", "result.docx", "--force", "--json"]);
    expect(result.exitCode).not.toBe(0);
    expect(result.publish).not.toHaveBeenCalled();
  }
});

it("advertises Boolean checked state consistently in typed APIs, help and schema", () => {
  expectTypeOf<docx.DocxOperationArguments<"fields.set">>().toHaveProperty("checked").toEqualTypeOf<boolean | undefined>();
  expectTypeOf<docx.DocxBatchArgumentMap["fields.set"]>().toHaveProperty("checked").toEqualTypeOf<boolean | undefined>();
  const discovery = (...args: string[]) => docx.getDocxDiscovery(docx.parseDocxArguments(args.map(s => new TextEncoder().encode(s))))!;
  expect(discovery("schema", "fields", "set").data).toMatchObject({ operations: [{ input: { properties: { checked: { type: "boolean" } } } }] });
  expect(discovery("help", "fields", "set").human).toContain("--checked true|false");
  const schema = (discovery("schema", "fields", "set").data as DocxSchemaData).operations[0]!.input;
  const validate = new Ajv2020({ strict: false }).compile(schema);
  expect(validate({ field: 1, checked: false, output: "-" })).toBe(true);
  expect(validate({ field: 1, checked: true, result: "☑", output: "-" })).toBe(false);
  for (const option of ["result", "update", "kind", "target", "levels"]) {
    expect(() => docx.parseDocxArguments(["fields", "set", "input.docx", "--field", "1", "--checked", "true", `--${option}`, option === "update" ? "true" : "PAGE", "--output", "-"].map(s => new TextEncoder().encode(s)))).toThrow();
  }
});
