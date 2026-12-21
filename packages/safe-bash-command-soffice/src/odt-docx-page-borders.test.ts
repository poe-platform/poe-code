import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, readZipArchiveEntries, runSofficeFileCli } from "./index.js";
import recorded from "./fixtures/odt-docx-page-borders/expected.json" with {type: "json"};

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attributes = (node?: XmlElement) => Object.fromEntries(node?.attributes.map(a => [a.localName, a.value]) ?? []);

// Saved DOCX section properties recorded with @matbee/libreoffice-converter
// 2.7.2 WASM. Side-specific inputs omit conflicting border/padding shorthands.
// Exercise each distinct border/distance once, plus the other two font families.
for (const sample of recorded) it(`preserves page borders and body margins (${sample.file})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-page-borders/${sample.file}`, import.meta.url)));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "docx", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.odt"]);
    const document = parseXml(new TextDecoder().decode(readZipArchiveEntries(await readFuseFile(fs, "/input.docx")).get("word/document.xml")));
    const nodes = [...elements(document)], sections = nodes.filter(n => n.localName === "sectPr");
    assert.equal(sections.length, 1);
    const section = sections[0]!;
    const borders = section.children.find(n => n.localName === "pgBorders");
    assert.deepEqual({attributes: attributes(borders), edges: Object.fromEntries(borders?.children.map(edge => [edge.localName, attributes(edge)]) ?? [])}, sample.pageBorders);
    const margins = attributes(section.children.find(n => n.localName === "pgMar"));
    assert.deepEqual(Object.fromEntries(["top", "bottom", "left", "right"].map(side => [side, margins[side]])), sample.margins);
    assert.deepEqual(attributes(section.children.find(n => n.localName === "pgSz")), sample.pageSize);
    assert.deepEqual(nodes.filter(n => n.localName === "p").map(p => [...elements(p)].filter(n => n.localName === "t").map(n => n.text).join("")), sample.text);
    assert.equal(nodes.filter(n => n.localName === "pageBreakBefore").length, 1);
  } finally {await fs.destroy();}
});

it("retains page borders through the file API", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", new Uint8Array(await readFile(new URL("./fixtures/odt-docx-page-borders/odt-docx-page-border-arial-all.odt", import.meta.url))));
    const result = await runSofficeFileCli(["--convert-to", "docx", "/input.odt"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    const document = parseXml(new TextDecoder().decode(readZipArchiveEntries(await readFuseFile(fs, "/input.docx")).get("word/document.xml")));
    assert.deepEqual([...elements(document)].find(n => n.localName === "pgBorders")?.children.map(n => n.localName), ["top", "left", "bottom", "right"]);
  } finally {await fs.destroy();}
});

for (const failure of ["input", "output", "cancel"] as const) it(`preserves files and cleans working storage on page-border ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-docx-page-borders/odt-docx-page-border-arial-all.odt", import.meta.url))), previous = new TextEncoder().encode("previous DOCX");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.docx", previous);
    const reason = new Error("cancel page border conversion");
    const command = createSofficeCommand({limits: failure === "input" ? {maxInputBytes: 1} : failure === "output" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "docx", "/input.odt"]), signal: controller.signal, stdin: toByteSource(""),
      stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}, stderr: {async write() {}}}),
    error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.odt"]);
  } finally {await fs.destroy();}
});
