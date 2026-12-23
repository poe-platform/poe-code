import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { tokenizeRtf } from "safe-bash-command-unrtf";
import { createSofficeCommand, readZipArchiveEntries } from "./index.js";
import recorded from "./fixtures/odt-story-after/wasm.json" with {type: "json"};

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attribute = (node: XmlElement | undefined, name: string) => node?.attributes.find(value => value.localName === name)?.value;

// Original inputs and compact measurements from Matbee LibreOffice WASM 2.7.2.
// The body inheritance/reset inputs use the qualified named common parent.
// Story comparisons use internal gaps, excluding unrelated container geometry.
for (const sample of recorded.cases) for (const format of ["pdf", "docx", "rtf"] as const)
it(`preserves recorded paragraph space after: ${sample.name} -> ${format}`, async () => {
  const source = new Uint8Array(await readFile(new URL(`./fixtures/odt-story-after/${sample.name}.odt`, import.meta.url)));
  assert.equal(createHash("sha256").update(source).digest("hex"), sample.inputSha256);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", source);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", format, "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), source);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", `input.${format}`].sort());
    const output = await readFuseFile(fs, `/input.${format}`);
    if (format === "docx") {
      const parts = readZipArchiveEntries(output);
      let checked = 0;
      for (const [path, bytes] of parts) {
        const kind = path.startsWith("word/header") ? "word/header1.xml" : path.startsWith("word/footer") ? "word/footer1.xml" : path === "word/document.xml" ? "body" : undefined;
        if (!kind || !(kind in sample.paragraphs)) continue;
        const nodes = [...elements(parseXml(new TextDecoder().decode(bytes)))];
        if (!nodes.some(node => node.localName === "t")) continue;
        const paragraphs = nodes.filter(node => node.localName === "p");
        assert.deepEqual(paragraphs.map(paragraph => {
          const spacing = paragraph.children.find(node => node.localName === "pPr")?.children.find(node => node.localName === "spacing");
          return {text: [...elements(paragraph)].filter(node => node.localName === "t").map(node => node.text).join(""),
            before: Number(attribute(spacing, "before") ?? 0), after: Number(attribute(spacing, "after") ?? 0)};
        }), sample.paragraphs[kind]);
        assert.equal(nodes.filter(node => node.localName === "br").length, sample.kind === "body" ? 3 : 0);
        checked++;
      }
      assert.equal(checked, sample.kind === "body" ? 1 : 2);
    } else if (format === "rtf") {
      let state = {part: "", before: 0, after: 0};
      const stack: typeof state[] = [];
      const actual: Record<string, {text: string; before: number; after: number}[]> = {};
      let text = "", breaks = 0;
      for await (const token of tokenizeRtf(toByteSource(output), {signal: new AbortController().signal})) {
        if (token.kind === "open") {stack.push(state); state = {...state};}
        else if (token.kind === "close") state = stack.pop()!;
        else if (token.kind === "control") {
          if (token.name === "header" || token.name === "footer") state.part = `word/${token.name}1.xml`;
          if (token.name === "pard") {state.part ||= "body"; state.before = 0; state.after = 0;}
          if (token.name === "sb") state.before = token.parameter!;
          if (token.name === "sa") state.after = token.parameter!;
          if (token.name === "line" && state.part in sample.paragraphs) breaks++;
          if (token.name === "par") {
            (actual[state.part] ??= []).push({text, before: state.before, after: state.after}); text = "";
          }
        } else if (token.kind === "byte" && state.part) text += String.fromCharCode(token.byte);
      }
      for (const [part, expected] of Object.entries(sample.paragraphs)) assert.deepEqual(actual[part], expected);
      assert.equal(breaks, sample.kind === "body" ? 3 : 0);
    } else {
      const pdf = PdfDocument.load(output);
      assert.equal(pdf.pageCount, sample.baselines.length);
      for (let page = 0; page < pdf.pageCount; page++) {
        const rows = new Map<number, string>();
        for (const glyph of pdf.getPage(page).evaluateDisplayList().glyphs) {
          const y = Math.round((792 - glyph.baselineY) * 100) / 100;
          rows.set(y, (rows.get(y) ?? "") + glyph.unicode);
        }
        const actual = [...rows].map(([y, text]) => ({y, text})).sort((a, b) => a.y - b.y);
        for (const prefix of sample.kind === "body" ? [""] : ["HDR", "FTR"]) {
          const expected = sample.baselines[page]!.filter(row => row.text.startsWith(prefix));
          const story = actual.filter(row => row.text.startsWith(prefix));
          assert.deepEqual(story.map(row => row.text), expected.map(row => row.text));
          assert.deepEqual(story.map(row => Math.round((row.y - story[0]!.y) * 100)), expected.map(row => Math.round((row.y - expected[0]!.y) * 100)));
        }
        if (sample.kind === "story") assert.ok(actual.some(row => row.text === `BODY ${page + 1}`));
      }
    }
  } finally {await fs.destroy();}
});
