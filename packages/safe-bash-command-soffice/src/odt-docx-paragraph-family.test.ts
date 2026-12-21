import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, readZipArchiveEntries } from "./index.js";

const child = (node: XmlElement | undefined, name: string) => node?.children.find(n => n.localName === name);
const attr = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.localName === name)?.value;

// Matbee 2.7.2 / LibreOffice WASM 24.8.8 ODT-to-DOCX records. Marks include
// automatic paragraph overrides (unlike RTF's named/default origins).
// For the 14 trailing cases, restoring size alone still mismatched the reference;
// restoring both mark properties matched whole pages at 144/288/576 DPI.
// Runs record prior visible formatting and break structure. Break-only run
// properties are an independent defect, so their missing values are not frozen.
// Empty-paragraph preservation is deliberately outside this retained-body matrix.
const recorded: {
  input: string;
  sha256: string;
  marks: string[];
  runs: {text: string; breaks: number; family?: string | null; size?: number | null}[];
}[] = JSON.parse(await readFile(new URL("./fixtures/odt-docx-paragraph-family/recorded.json", import.meta.url), "utf8"));

for (const sample of recorded) it(`preserves recorded DOCX paragraph-mark families: ${sample.input}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/${sample.input}`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "docx", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.odt"]);
    const parts = readZipArchiveEntries(await readFuseFile(fs, "/input.docx"));
    const document = parseXml(new TextDecoder().decode(parts.get("word/document.xml")));
    const paragraphs = child(document, "body")!.children.filter(node => node.localName === "p");
    const runs = paragraphs.flatMap(p => p.children.filter(node => node.localName === "r")).map(run => {
      const properties = child(run, "rPr"), size = attr(child(properties, "sz"), "val");
      const text = run.children.filter(node => node.localName === "t").map(node => node.text).join("");
      return {text,
        breaks: run.children.filter(node => node.localName === "br").length,
        ...(text ? {family: attr(child(properties, "rFonts"), "ascii") ?? null, size: size === undefined ? null : Number(size) / 2} : {})};
    });
    assert.deepEqual(runs, sample.runs, "visible formatting and break structure remain independent of paragraph marks");
    assert.deepEqual(paragraphs.map(p => {
      const properties = child(p, "pPr");
      assert.equal(properties?.children.filter(node => node.localName === "rPr").length, 1);
      const family = child(child(properties, "rPr"), "rFonts");
      assert.equal(attr(family, "hAnsi"), attr(family, "ascii"));
      return attr(family, "ascii");
    }), sample.marks);
  } finally {await fs.destroy();}
});
