import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {tokenizeRtf} from "safe-bash-command-unrtf";
import {createSofficeCommand, readZipArchiveEntries, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/odt-page-numerals.json" with {type: "json"};

async function convert(input: Uint8Array, format: string, source = "odt") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, `/input.${source}`, input);
    const args = ["--headless", "--convert-to", format, `/input.${source}`];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
    const result = source === "odt"
      ? await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io})
      : await runSofficeFileCli(args, {filesystem: fs, ...io});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, `/input.${source}`), input);
    return await readFuseFile(fs, `/input.${format}`);
  } finally {await fs.destroy();}
}

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}

for (const sample of reference.cases) for (const format of ["pdf", "docx", "rtf"]) {
  it(`preserves recorded explicit PAGE numerals: ${sample.name} to ${format}`, async () => {
    const input = new Uint8Array(Buffer.from(sample.inputBase64, "base64"));
    assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
    const output = await convert(input, format);
    const expectedValue = sample.pages[0]!.lines.find(line => line.startsWith("FTR ["))!.split("[")[1]!.split("]")[0];
    const switches: Record<string, string> = {i: "roman", I: "ROMAN", a: "alphabetic", A: "ALPHABETIC"};
    const expectedInstruction = switches[expectedValue!] ? `PAGE \\* ${switches[expectedValue!]}` : "PAGE";
    const instructions: string[] = [];
    if (format === "docx") {
      for (const [name, bytes] of readZipArchiveEntries(output)) {
        if (!name.startsWith("word/header") && !name.startsWith("word/footer")) continue;
        for (const node of elements(parseXml(new TextDecoder().decode(bytes)))) {
          if (node.localName === "fldSimple") instructions.push(node.attributes.find(attribute => attribute.localName === "instr")!.value.trim());
        }
      }
    } else if (format === "rtf") {
      let depth = 0, fieldDepth = 0, instruction = "";
      for await (const token of tokenizeRtf(toByteSource(output), {signal: new AbortController().signal})) {
        if (token.kind === "open") depth++;
        if (token.kind === "control" && token.name === "fldinst") fieldDepth = depth;
        if (fieldDepth && token.kind === "byte") instruction += String.fromCharCode(token.byte);
        if (fieldDepth && token.kind === "symbol" && token.name === "\\") instruction += "\\";
        if (token.kind === "close") {
          if (depth === fieldDepth) {instructions.push(instruction.trim()); instruction = ""; fieldDepth = 0;}
          depth--;
        }
      }
      assert.equal(depth, 0);
    }
    if (format !== "pdf") {
      assert.equal(instructions.length, sample.name.startsWith("stories-") ? 2 : 1);
      assert.deepEqual(instructions.map(instruction => instruction === "PAGE \\* ARABIC" ? "PAGE" : instruction), Array(instructions.length).fill(expectedInstruction));
    }
    const pdf = PdfDocument.load(format === "pdf" ? output : await convert(output, "pdf", format));
    assert.equal(pdf.pageCount, sample.pages.length);
    for (const [index, expected] of sample.pages.entries()) {
      const page = pdf.getPage(index);
      assert.deepEqual(page.extractText().trim().split("\n").filter(Boolean).sort(), expected.lines);
      assert.deepEqual([page.width, page.height], expected.size);
    }
  });
}
