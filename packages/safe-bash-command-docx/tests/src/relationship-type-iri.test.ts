import { Volume } from "memfs";
import { expect, it, onTestFinished } from "vitest";
import { Shell } from "@poe-platform/safe-bash";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { docxCommands } from "@poe-platform/safe-bash/commands/docx";
import { Document, executeDocumentBatch, createDocxInspectionCommandEngine, inspectDocument, writeArchive } from "../../src/sdk.js";
import { textFixture, textContext } from "../../../safe-bash-docx-engine/tests/fixtures/text.js";
import { readPackage } from "../../../safe-bash-docx-engine/tests/assertions.js";

const enc = (value: string) => new TextEncoder().encode(value);
const mc = "http://schemas.openxmlformats.org/markup-compatibility/2006";
const pr = "http://schemas.openxmlformats.org/package/2006/relationships";
const cases = [
  ["empty", "", false], ["relative", "relative-type", false], ["digit scheme", "1audit:value", false],
  ["fragment", "urn:original:audit#fragment", false], ["space", "urn:original:audit space", false],
  ["bad escape", "urn:original:audit%GG", false], ["bad authority", "custom://[invalid]/", false],
  ["empty absolute", "custom:", true], ["urn", "urn:original:audit", true],
  ["IRI", "https://例.example/海", true], ["opaque spelling", "CUSTOM:Keep%2fCase?query", true],
  ["IPv6", "custom://[2001:db8::1]:81/path", true], ["IPvFuture", "custom://[vF.example:future]/path", true]
] as const;
for (const strict of [false, true]) for (const kind of ["docx", "dotx"] as const)
for (const route of ["model", "sdk", "shell"] as const)
for (const owner of ["root", "document"] as const)
for (const carrier of ["direct", "choice", "fallback", "process", "inactive"] as const)
it.each(cases)(`${route} enforces relationship Type %s in ${owner}/${carrier}; ${kind} strict=${strict}`, async (_label, type, valid) => {
  const parts = readPackage(await textFixture('<w:p><w:r><w:t>Original coast</w:t></w:r></w:p>', {}, strict));
  const name = owner === "root" ? "_rels/.rels" : "word/_rels/document.xml.rels";
  const row = `<Relationship Id="audit" Type="${type}" Target="/word/document.xml"/>`;
  const wrapper = carrier === "direct" ? row : carrier === "process" ? `<f:pass xmlns:f="urn:original:future" xmlns:mc="${mc}" mc:Ignorable="f" mc:ProcessContent="f:pass">${row}</f:pass>` : `<mc:AlternateContent xmlns:mc="${mc}" xmlns:pr="${pr}" xmlns:f="urn:original:future"><mc:Choice Requires="${carrier === "fallback" ? "f" : "pr"}">${carrier === "choice" ? row : ""}</mc:Choice><mc:Fallback>${carrier === "choice" ? "" : row}</mc:Fallback></mc:AlternateContent>`;
  parts.set(name, enc(new TextDecoder().decode(parts.get(name)!).replace("</Relationships>", wrapper + "</Relationships>")));
  if (kind === "dotx") parts.set("[Content_Types].xml", enc(new TextDecoder().decode(parts.get("[Content_Types].xml")!).replace("wordprocessingml.document.main+xml", "wordprocessingml.template.main+xml")));
  const volume = Volume.fromJSON({ "/input": "", "/output": "" });
  await writeArchive({ comment: new Uint8Array(), members: [...parts].map(([name, bytes]) => ({ name, bytes, directory: false, modified: new Date("2026-01-02T03:04:06Z") })) }, { async write(bytes) { volume.appendFileSync("/input", bytes); } }, { order: "input", compression: "store" }, textContext);
  const input = new Uint8Array(volume.readFileSync("/input") as Buffer), admitted = valid || carrier === "inactive";
  const sink = { async write(bytes: Uint8Array) { volume.appendFileSync("/output", bytes); } };
  const operations = [{ operation: "model.document.Document.paragraphs.get", receiver: { resultHandle: "document" }, arguments: {}, resultHandle: "paragraphs" }, { operation: "model.text.paragraph.Paragraph.text.set", receiver: { resultHandle: "paragraphs", index: 0 }, arguments: { value: "Revised coast" } }];
  if (route === "model") {
    if (!admitted) await expect(Document(input, textContext)).rejects.toMatchObject({ code: "invalid-package" });
    else { const doc = await Document(input, textContext); const rels = owner === "root" ? doc.part.package.rels : doc.part.rels; expect(rels.has("audit")).toBe(carrier !== "inactive"); if (carrier !== "inactive") expect(rels.at("audit").reltype).toBe(type); doc.paragraphs[0]!.text = "Revised coast"; await doc.save(sink); }
  } else if (route === "sdk") {
    if (admitted) { const report = await inspectDocument(input, textContext); expect(report.relationships.find(edge => edge.owner === (owner === "root" ? "/" : "/word/document.xml") && edge.id === "audit")?.type).toBe(carrier === "inactive" ? undefined : type); }
    else await expect(inspectDocument(input, textContext)).rejects.toMatchObject({ code: "invalid-package" });
    const result = executeDocumentBatch(input, { version: 1, operations }, { output: "-" }, { ...textContext, encoding: { order: "input", compression: "store" }, stdout: sink });
    if (admitted) await result; else await expect(result).rejects.toMatchObject({ code: "invalid-package" });
  } else {
    const fs = createMemoryFuseFileSystem(); onTestFinished(() => fs.destroy()); await writeFuseFile(fs, "/input", input); await writeFuseFile(fs, "/output", enc("sentinel")); await writeFuseFile(fs, "/ops", enc(JSON.stringify({ version: 1, operations })));
    const shell = new Shell({ fs }).use(docxCommands({ engine: createDocxInspectionCommandEngine({ limits: textContext.limits }) }));
    const inspected = await shell.exec("docx inspect /input --json"); expect(inspected.exitCode, inspected.stdout + inspected.stderr).toBe(admitted ? 0 : 1);
    if (!admitted) expect(JSON.parse(inspected.stdout)).toMatchObject({ ok: false, data: null, affected: 0, errors: [{ code: "invalid-package" }] });
    const result = await shell.exec("docx batch /input --ops-file /ops --output /output --force --json"); expect(result.exitCode, result.stdout + result.stderr).toBe(admitted ? 0 : 1);
    if (admitted) volume.writeFileSync("/output", await readFuseFile(fs, "/output"));
    else { expect(JSON.parse(result.stdout)).toMatchObject({ ok: false, data: null, affected: 0, errors: [{ code: "invalid-package" }] }); expect(await readFuseFile(fs, "/output")).toEqual(enc("sentinel")); }
    expect(await readFuseFile(fs, "/input")).toEqual(input);
  }
  if (admitted) {
    const output = new Uint8Array(volume.readFileSync("/output") as Buffer), saved = readPackage(output);
    for (const [part, bytes] of parts) if (part !== "word/document.xml") expect(saved.get(part)).toEqual(bytes);
    expect((await Document(output, textContext)).paragraphs[0]!.text).toBe("Revised coast");
  } else expect(volume.readFileSync("/output")).toHaveLength(0);
  expect(volume.readFileSync("/input")).toEqual(Buffer.from(input));
});
