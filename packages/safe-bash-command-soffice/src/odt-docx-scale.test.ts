import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeFileCli } from "./index.js";
import recorded from "./fixtures/odt-docx-scale/expected.json" with { type: "json" };

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attribute = (node: XmlElement | undefined, name: string) => node?.attributes.find(attr => attr.localName === name)?.value;
function inspect(bytes: Uint8Array) {
  const document = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("word/document.xml")));
  return [...elements(document)].filter(node => node.localName === "r").flatMap(run => {
    const properties = run.children.find(node => node.localName === "rPr")?.children ?? [];
    const property = (name: string) => properties.find(node => node.localName === name);
    const text = [...elements(run)].filter(node => node.localName === "t").map(node => node.text).join("");
    return [...text].map(text => ({text, family: attribute(property("rFonts"), "ascii"), size: attribute(property("sz"), "val"), color: attribute(property("color"), "val"), width: Number(attribute(property("w"), "val") ?? 100)}));
  });
}
async function convert(input: Uint8Array, route: "command" | "file" | "map" = "command") {
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.odt", input]]), original = input.slice();
  await writeFuseFile(fs, "/input.odt", input);
  const args = ["--headless", "--convert-to", "docx", "/input.odt"];
  const io = {stdout: {async write() {}}, stderr: {async write() {}}};
  const result = route === "map" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
  assert.equal(result.exitCode, 0);
  assert.deepEqual(input, original);
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
  assert.deepEqual(files.get("/input.odt"), original);
  return route === "map" ? files.get("/input.docx")! : readFuseFile(fs, "/input.docx");
}

// Original inputs and resolved w:w values recorded with
// @matbee/libreoffice-converter 2.7.2 WASM. DOCX clamps 750% to 600%.
for (const sample of recorded) it(`preserves horizontal scale for ${sample.file}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-scale/${sample.file}`, import.meta.url)));
  assert.deepEqual(inspect(await convert(input)), [..."ABC"].map((text, index) => ({text, family: sample.family, size: "36", color: "3466A3", width: sample.widths[index]})));
});

for (const route of ["file", "map"] as const) it(`restores horizontal scale after an explicit normal reset through the ${route} API`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-docx-scale/odt-docx-scale-arial-scale150-nested.odt", import.meta.url)));
  const output = await convert(input, route);
  assert.deepEqual(inspect(output).map(run => run.width), [150, 100, 150]);
  const document = parseXml(new TextDecoder().decode(readZipArchiveEntries(output).get("word/document.xml")));
  assert.deepEqual([...elements(document)].filter(node => node.localName === "w").map(node => attribute(node, "val")), ["150", "100", "150"]);
});

for (const mode of ["cancel", "output-limit"] as const) it(`keeps source and existing output on scaled DOCX ${mode}`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-docx-scale/odt-docx-scale-arial-scale150-nested.odt", import.meta.url)));
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.docx", previous);
  await assert.rejects(runSofficeFileCli(["--convert-to", "docx", "/input.odt"], {filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 10} : {}, inputBudget: {check() { if (mode === "cancel") setTimeout(() => controller.abort(), 0); }}, stdout: {async write() {}}, stderr: {async write() {}}}));
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
});
