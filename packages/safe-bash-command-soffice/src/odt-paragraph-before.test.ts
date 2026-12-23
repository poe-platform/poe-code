import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {tokenizeRtf} from "safe-bash-command-unrtf";
import {createSofficeCommand, readZipArchiveEntries} from "./index.js";
import recorded from "./fixtures/odt-paragraph-before/recorded.json" with {type: "json"};

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}

// Exact qualified ODTs and effective paragraph values from recorded WASM
// exports and DOCX/RTF rereads. Named body parents replace excluded probes.
for (const sample of recorded.cases) for (const format of sample.kind === "story" ? ["pdf", "docx", "rtf"] : ["rtf"])
it(`preserves ${sample.file} space before in ${format}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-paragraph-before/${sample.file}`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", format, "/input.odt"]), signal,
      stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    const output = await readFuseFile(fs, `/input.${format}`);
    if (format === "pdf") {
      const pdf = PdfDocument.load(output);
      assert.equal(pdf.pageCount, 3);
      for (let index = 0; index < pdf.pageCount; index++) {
        const page = pdf.getPage(index), glyphs = page.evaluateDisplayList().glyphs;
        assert.deepEqual([page.width, page.height], [612, 792]);
        const lines = new Map<number, string>();
        for (const glyph of glyphs) lines.set(glyph.matrix[5], (lines.get(glyph.matrix[5]) ?? "") + glyph.unicode);
        for (const prefix of ["HDR", "FTR"]) {
          const story = [...lines].filter(([, text]) => text.startsWith(prefix));
          assert.deepEqual(story.map(([, text]) => text), ["One", "Two", "Three"].map(text => `${prefix} ${text}`));
          const gaps = [story[0]![0] - story[1]![0], story[1]![0] - story[2]![0]];
          for (const [i, expected] of [recorded.storyBaselineGap + sample.before, recorded.storyBaselineGap].entries())
            assert.ok(Math.abs(gaps[i]! - expected) < 0.001, `${prefix}: ${gaps}, expected ${expected}`);
        }
        assert.ok([...lines.values()].includes(`BODY ${index + 1}`));
      }
    } else if (format === "docx") {
      let count = 0;
      for (const [path, bytes] of readZipArchiveEntries(output)) {
        if (!path.startsWith("word/header") && !path.startsWith("word/footer")) continue;
        if (!path.endsWith(".xml")) continue;
        const nodes = [...elements(parseXml(new TextDecoder().decode(bytes)))];
        const paragraphs = nodes.filter(node => node.localName === "p");
        const prefix = path.startsWith("word/header") ? "HDR" : "FTR";
        assert.deepEqual(paragraphs.map(p => [...elements(p)].filter(n => n.localName === "t").map(n => n.text).join("")), ["One", "Two", "Three"].map(text => `${prefix} ${text}`));
        for (const [i, paragraph] of paragraphs.entries()) {
          const spacing = [...elements(paragraph)].find(node => node.localName === "spacing");
          const value = (name: string) => Number(spacing?.attributes.find(a => a.localName === name)?.value ?? 0);
          assert.equal(value("before"), i === 1 ? sample.before * 20 : 0);
          assert.equal(value("after"), 0);
        }
        count++;
      }
      assert.equal(count, 2);
    } else {
      let state = {story: "body", before: 0, after: 0, text: "", paragraph: false};
      const stack: typeof state[] = [], paragraphs: typeof state[] = [];
      let pages = 1;
      for await (const token of tokenizeRtf(toByteSource(output), {signal})) {
        if (token.kind === "open") {stack.push(state); state = {...state};}
        else if (token.kind === "close") {
          const parent = stack.pop()!;
          if (parent.paragraph && parent.story === state.story) parent.text = state.text;
          state = parent;
        } else if (token.kind === "byte" && state.paragraph) state.text += String.fromCharCode(token.byte);
        else if (token.kind === "control") {
          if (token.name === "header" || token.name === "footer") state.story = token.name;
          if (token.name === "pard") Object.assign(state, {before: 0, after: 0, text: "", paragraph: true});
          if (token.name === "sb") state.before = token.parameter!;
          if (token.name === "sa") state.after = token.parameter!;
          if (token.name === "line") state.text += "\n";
          if (token.name === "page") pages++;
          if (token.name === "par") {paragraphs.push({...state}); state.paragraph = false;}
        }
      }
      assert.equal(stack.length, 0);
      assert.equal(pages, sample.kind === "story" ? 3 : 1);
      if (sample.kind === "story") assert.deepEqual(paragraphs.filter(p => p.story === "body").map(p => p.text), ["BODY 1", "BODY 2", "BODY 3"]);
      for (const story of sample.kind === "story" ? ["header", "footer"] : ["body"]) {
        const actual = paragraphs.filter(p => p.story === story);
        assert.equal(actual.length, 3);
        assert.deepEqual(actual.map(p => p.before), [0, sample.before * 20, 0]);
        assert.deepEqual(actual.map(p => p.after), [0, 0, 0]);
        if (story === "body") assert.deepEqual(actual.map(p => p.text), ["First", "Middle", "Last"].map(text => `${text} marker\nBody line`));
        else assert.deepEqual(actual.map(p => p.text), ["One", "Two", "Three"].map(text => `${story === "header" ? "HDR" : "FTR"} ${text}`));
      }
    }
  } finally {await fs.destroy();}
});
