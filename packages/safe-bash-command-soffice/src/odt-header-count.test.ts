import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {tokenizeRtf} from "safe-bash-command-unrtf";
import {createSofficeCommand, readZipArchiveEntries, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/odt-header-count/reference.json" with {type: "json"};

async function convert(input: Uint8Array, format: string, source = "odt", route = "command") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, `/input.${source}`, input);
    const args = ["--headless", "--convert-to", format, `/input.${source}`];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, `/input.${source}`), input);
    return await readFuseFile(fs, `/input.${format.split(":")[0]}`);
  } finally {await fs.destroy();}
}

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}

for (const sample of reference.cases) {
  for (const format of sample.docx ? [sample.format, "docx"] : [sample.format]) it(`preserves recorded live header totals: ${sample.name} to ${format}`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-header-count/${sample.name}.odt`, import.meta.url)));
    assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
    const output = await convert(input, format);
    if (format === "docx") {
      const entries = readZipArchiveEntries(output);
      for (const [name, expected] of Object.entries(sample.docx!)) {
        const nodes = [...elements(parseXml(new TextDecoder().decode(entries.get(name))))];
        assert.deepEqual(nodes.filter(node => node.localName === "fldSimple").map(node =>
          node.attributes.find(attribute => attribute.localName === "instr")?.value.trim()), expected);
      }
    } else if (format === "rtf") {
      const stories: Record<string, string[]> = {};
      let depth = 0, storyDepth = 0, fieldDepth = 0, story = "", instruction = "";
      for await (const token of tokenizeRtf(toByteSource(output), {signal: new AbortController().signal})) {
        if (token.kind === "open") depth++;
        if (token.kind === "control" && ["header", "footer"].includes(token.name)) {
          assert.equal(depth, 2);
          story = token.name; storyDepth = depth; stories[story] = [];
        }
        if (story && token.kind === "control" && token.name === "fldinst") fieldDepth = depth;
        if (fieldDepth && token.kind === "byte") instruction += String.fromCharCode(token.byte);
        if (token.kind === "close") {
          if (depth === fieldDepth) {stories[story]!.push(instruction.trim()); instruction = ""; fieldDepth = 0;}
          if (depth === storyDepth) {story = ""; storyDepth = 0;}
          depth--;
        }
      }
      assert.equal(depth, 0);
      assert.deepEqual(stories, sample.stories);
    }
    const pdf = PdfDocument.load(format === "pdf" ? output : await convert(output, "pdf", format, "file"));
    assert.equal(pdf.pageCount, sample.pages.length);
    for (const [index, expected] of sample.pages.entries()) {
      const page = pdf.getPage(index);
      assert.deepEqual(page.extractText().trim().split("\n").filter(Boolean).sort(), expected.lines);
      assert.deepEqual([page.width, page.height], expected.size);
    }
  });
}

it("resolves the full header total before selecting a single PDF page through the file API", async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-header-count/count.odt", import.meta.url)));
  const pdf = PdfDocument.load(await convert(input, 'pdf:writer_pdf_Export:{"PageRange":{"type":"string","value":"2"}}', "odt", "file"));
  assert.equal(pdf.pageCount, 1);
  assert.deepEqual(pdf.getPage(0).extractText().trim().split("\n").filter(Boolean).sort(), reference.cases[0]!.pages[1]!.lines);
});

for (const format of ["pdf", "docx", "rtf"]) for (const mode of ["cancel", "output-limit"]) it(`preserves source and destination on header count ${format} ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-header-count/count.odt", import.meta.url)));
  const previous = new TextEncoder().encode("previous output");
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, `/input.${format}`, previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", format, "/input.odt"], {
      filesystem: mode === "cancel" ? {...fs, async publish(...args) {controller.abort(); return fs.publish!(...args);}} : fs,
      signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 10} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    }));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, `/input.${format}`), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), [`input.${format}`, "input.odt"].sort());
  } finally {await fs.destroy();}
});
