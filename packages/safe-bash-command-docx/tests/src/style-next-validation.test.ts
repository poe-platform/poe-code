import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { readFile } from "node:fs/promises";
import { Volume } from "memfs";
import { expect, it, onTestFinished } from "vitest";
import * as docx from "../../src/sdk.js";
import { paragraph, textContext, textFixture, w } from "../engine-fixtures/fixtures/text.js";

const styles = (owner: string, target: string) => `<w:style w:type="${owner}" w:styleId="Owner"><w:name w:val="Owner"/><w:next w:val="${target === "missing" ? "Missing" : "Target"}"/></w:style>` + (target === "missing" ? "" : `<w:style w:type="${target}" w:styleId="Target"><w:next w:val="Owner"/></w:style>`);
const fixture = (xml: string, strict = false) => textFixture(paragraph("Original 日本 עברית"), { styles: { kind: "styles", xml: `<w:styles xmlns:w="${w}">${xml}</w:styles>` } }, strict);
async function command(input: Uint8Array, args: string[], signal = textContext.signal) {
  const filesystem = createMemoryFuseFileSystem();
  onTestFinished(() => filesystem.destroy());
  await writeFuseFile(filesystem, "/input.docx", input);
  const sentinel = new TextEncoder().encode("Keep destination");
  await writeFuseFile(filesystem, "/output.docx", sentinel);
  let stdout = "", stderr = "";
  const result = await docx.createDocxInspectionCommandEngine({ limits: textContext.limits }).execute({
    args: args.map(s => new TextEncoder().encode(s)), cwd: "/", signal, filesystem,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  expect(await readFuseFile(filesystem, "/input.docx")).toEqual(input);
  const output = await readFuseFile(filesystem, "/output.docx");
  if (result.exitCode !== 0) expect(output).toEqual(sentinel);
  return { result, output, stdout, stderr };
}
const edit = ["properties", "set", "/input.docx", "--name", "title", "--value", "Reviewed", "--output", "/output.docx", "--force", "--json"];

it("validates the native table self-next fixture and edits its title through SDK and CLI", async () => {
  const input = new Uint8Array(await readFile(new URL("../fixtures/style-next/table-self-next.docx", import.meta.url)));
  const original = input.slice();
  expect(await docx.validateDocument(input, textContext, { profile: "core-v1" })).toMatchObject({ valid: true });
  const volume = Volume.fromJSON({ "/output": "" });
  await docx.editDocumentProperties(input, { operation: "properties.set", name: "title", value: "Reviewed", output: "-" }, {
    ...textContext, encoding: { order: "input", compression: "store" },
    stdout: { async write(bytes) { volume.appendFileSync("/output", bytes); } }
  });
  expect(input).toEqual(original);
  const cli = await command(input, edit);
  expect(cli.result.exitCode, cli.stderr).toBe(0);
  const before = await docx.readArchive(input, textContext);
  for (const bytes of [new Uint8Array(volume.readFileSync("/output") as Buffer), cli.output]) {
    const after = await docx.readArchive(bytes, textContext);
    for (const name of ["word/styles.xml", "word/document.xml"])
      expect(after.members.find(m => m.name === name)?.bytes).toEqual(before.members.find(m => m.name === name)?.bytes);
    expect((await docx.inspectDocumentProperties(bytes, { name: "title" }, textContext)).items[0]?.properties[0]?.value).toBe("Reviewed");
  }
});

for (const strict of [false, true]) for (const owner of ["table", "character", "numbering", "paragraph"]) for (const target of ["table", "character", "numbering", "paragraph", "missing"])
it(`admits next ${owner} -> ${target}, strict=${strict}, preserving declarations on metadata edits`, async () => {
  const input = await fixture(styles(owner, target), strict);
  const archive = await docx.readArchive(input, textContext);
  const report = docx.validateDocumentArchive(archive);
  expect(report.valid, JSON.stringify(report)).toBe(true);
  const validation = await command(input, ["validate", "/input.docx", "--json"]);
  expect(validation.result.exitCode, validation.stderr).toBe(0);
  const changed = await command(input, edit);
  expect(changed.result.exitCode, changed.stderr).toBe(0);
  const after = await docx.readArchive(changed.output, textContext);
  for (const name of ["word/styles.xml", "word/document.xml"])
    expect(after.members.find(m => m.name === name)?.bytes).toEqual(archive.members.find(m => m.name === name)?.bytes);
  expect((await docx.inspectDocumentProperties(changed.output, { name: "title" }, textContext)).items[0]?.properties[0]?.value).toBe("Reviewed");
});

it.each([
  ['<w:style w:styleId="A"><w:basedOn w:val="B"/></w:style><w:style w:type="character" w:styleId="B"/>', "style-base-type"],
  ['<w:style w:styleId="A"><w:link w:val="B"/></w:style><w:style w:styleId="B"/>', "style-link-type"],
  ['<w:style w:styleId="A"><w:basedOn w:val="A"/></w:style>', "style-cycle"],
  ['<w:style w:styleId="A"><w:link w:val="A"/></w:style>', "style-link-cycle"],
  ['<w:style w:styleId="A"/><w:style w:styleId="A"/>', "style-id"]
])("keeps genuine style errors and atomic edit rejection: %s", async (xml, code) => {
  const input = await fixture(styles("table", "table") + xml);
  expect(docx.validateDocumentArchive(await docx.readArchive(input, textContext)).diagnostics).toContainEqual(expect.objectContaining({ code }));
  const changed = await command(input, edit);
  expect(changed.result.exitCode).not.toBe(0);
  expect(JSON.parse(changed.stdout).errors[0].code).toBe("invalid-package");
});

it("preserves existing output on malformed XML, exhausted budgets and cancellation", async () => {
  const malformed = await command(await fixture('<w:style>'), edit);
  expect(malformed.result.exitCode).not.toBe(0);
  const input = await fixture(styles("table", "table"));
  const limited = await command(input, [...edit, "--limit", "serializedOutput=1"]);
  expect(limited.result.exitCode).toBe(4);
  expect(limited.stdout).toBe("");
  const controller = new AbortController(); controller.abort();
  const cancelled = await command(input, edit, controller.signal);
  expect(cancelled.result.exitCode).not.toBe(0);
});
