import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attribute = (node: XmlElement, name: string) => node.attributes.find(a => a.localName === name)?.value;
async function convert(input: Uint8Array, route: "command" | "file" = "command") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const args = ["--headless", "--convert-to", "docx", "/input.odt"];
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.odt"]);
    return readZipArchiveEntries(await readFuseFile(fs, "/input.docx"));
  } finally {await fs.destroy();}
}

// Original inputs and saved-DOCX semantics recorded with
// @matbee/libreoffice-converter 2.7.2. Both background and displayBackgroundShape
// are required to paint both pages; explicit white retains them too.
for (const [font, family] of [["arial", "Arial"], ["times", "Times New Roman"], ["courier", "Courier New"]] as const) {
  for (const [color, expected] of [["none", undefined], ["transparent", undefined], ["white", "FFFFFF"], ["yellow", "FFF2CC"], ["red", "CC3344"], ["black", "000000"]] as const) {
    it(`retains the document page background in DOCX (${font}, ${color})`, async () => {
      const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-page-background/${font}-${color}.odt`, import.meta.url)));
      const parts = await convert(input);
      const document = parseXml(new TextDecoder().decode(parts.get("word/document.xml")));
      const background = document.children.find(n => n.localName === "background");
      assert.equal(background && attribute(background, "color"), expected);
      assert.deepEqual(document.children.map(n => n.localName), expected ? ["background", "body"] : ["body"]);
      const settings = parseXml(new TextDecoder().decode(parts.get("word/settings.xml")));
      assert.equal(settings.children.some(n => n.localName === "displayBackgroundShape"), expected !== undefined);
      assert.equal(attribute(settings.children.find(n => n.localName === "defaultTabStop")!, "val"), "1134");
      const body = document.children.find(n => n.localName === "body")!;
      const paragraphs = body.children.filter(n => n.localName === "p");
      assert.deepEqual(paragraphs.map(p => [...elements(p)].filter(n => n.localName === "t").map(n => n.text).join("")), ["First A", "Middle A", "Last A", "First B", "Middle B", "Last B"].map(marker => `${marker}: Alpha beta.`));
      assert.deepEqual(paragraphs.map(p => [...elements(p)].some(n => n.localName === "pageBreakBefore")), [false, false, false, true, false, false]);
      for (const run of [...elements(body)].filter(n => n.localName === "r")) {
        const properties = run.children.find(n => n.localName === "rPr")!.children;
        assert.equal(attribute(properties.find(n => n.localName === "rFonts")!, "ascii"), family);
        assert.equal(attribute(properties.find(n => n.localName === "sz")!, "val"), "36");
        assert.equal(attribute(properties.find(n => n.localName === "color")!, "val"), "3466A3");
      }
      const size = [...elements(body)].find(n => n.localName === "pgSz")!;
      assert.equal(attribute(size, "w"), "12240"); assert.equal(attribute(size, "h"), "15840");
      const margins = [...elements(body)].find(n => n.localName === "pgMar")!;
      for (const side of ["left", "right", "top", "bottom"]) assert.equal(attribute(margins, side), "1080");
      assert.ok([...elements(body)].every(n => !["shd", "drawing", "pict"].includes(n.localName)));
    });
  }
}

it("retains the same page background through the file API", async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-docx-page-background/arial-yellow.odt", import.meta.url)));
  assert.deepEqual(await convert(input, "file"), await convert(input));
});

for (const failure of ["input", "output", "cancel"] as const) it(`preserves background source and destination on DOCX ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-docx-page-background/arial-black.odt", import.meta.url))), previous = new TextEncoder().encode("previous DOCX");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.docx", previous);
    const reason = new Error("cancel page background conversion");
    const command = createSofficeCommand({limits: failure === "input" ? {maxInputBytes: 1} : failure === "output" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "docx", "/input.odt"]), signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}, stderr: {async write() {}}}), error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.odt"]);
  } finally {await fs.destroy();}
});
