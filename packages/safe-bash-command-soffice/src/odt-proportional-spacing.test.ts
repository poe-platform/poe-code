import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { tokenizeRtf } from "safe-bash-command-unrtf";
import { createSofficeCommand, readZipArchiveEntries } from "./index.js";
import proportional from "./fixtures/odt-proportional/wasm.json" with {type: "json"};
import exact from "./fixtures/odt-exact/wasm.json" with {type: "json"};
import minimum from "./fixtures/odt-minimum/wasm.json" with {type: "json"};
import leading from "./fixtures/odt-leading/wasm.json" with {type: "json"};

const cases = [...proportional.map(sample => ({...sample, fixture: "odt-proportional", rule: "auto"})),
  ...exact.map(sample => ({...sample, fixture: "odt-exact", rule: sample.line === 240 ? "auto" : "exact"})),
  ...minimum.map(sample => ({...sample, fixture: "odt-minimum", rule: "atLeast"})),
  ...leading.map(sample => ({...sample, fixture: "odt-leading", rule: "atLeast"}))];

const attribute = (node: XmlElement, name: string) => node.attributes.find(value => value.localName === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}

// Exact inputs and measurements recorded with @matbee/libreoffice-converter 2.7.2.
// 101% advances survive direct PDF, while DOCX/RTF save 242 (not layout's 243).
for (const sample of cases) for (const format of ["docx", "rtf", "pdf"] as const)
it(`preserves ODT spacing: ${sample.name} -> ${format}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/${sample.fixture}/${sample.name}.odt`, import.meta.url)));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", format, "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    const output = await readFuseFile(fs, `/input.${format}`);
    const reset = "reset" in sample ? sample.reset : sample.rule === "atLeast" ? 0 : 240;
    if (format === "docx") {
      const parts = readZipArchiveEntries(output);
      for (const path of sample.kind === "body" ? ["word/document.xml"] : ["word/header1.xml", "word/footer1.xml"]) {
        const nodes = [...elements(parseXml(new TextDecoder().decode(parts.get(path))))];
        const paragraphs = nodes.filter(node => node.localName === "p");
        assert.equal(paragraphs.length, sample.kind === "body" ? 3 : 1);
        assert.deepEqual(paragraphs.map((paragraph, index) => {
          const spacing = [...elements(paragraph)].find(node => node.localName === "spacing");
          if (!spacing || attribute(spacing, "line") === undefined) return 240;
          assert.equal(attribute(spacing, "lineRule"), sample.kind === "body" && index === 1 && sample.rule !== "atLeast" ? "auto" : sample.rule);
          return Number(attribute(spacing, "line"));
        }), sample.kind === "body" ? [sample.line, reset, sample.line] : [sample.line]);
        if (sample.kind === "body") {
          assert.equal(nodes.filter(node => node.localName === "br").length, 3);
          assert.equal(nodes.filter(node => node.localName === "t").map(node => node.text).join(""), "First markerBody lineReset markerBody lineResume markerBody line");
        } else assert.ok(nodes.filter(node => node.localName === "t").map(node => node.text).join("").startsWith(path.includes("header") ? "HDR Alpha" : "FTR Alpha"));
        assert.ok(nodes.filter(node => node.localName === "sz").every(node => Number(attribute(node, "val")) === sample.size * 2));
      }
    } else if (format === "rtf") {
      let state = {part: "", line: 240, mult: 1};
      const stack: typeof state[] = [];
      const text = new Map<string, {text: string; lines: number[]}>();
      for await (const token of tokenizeRtf(toByteSource(output), {signal: new AbortController().signal})) {
        if (token.kind === "open") {stack.push(state); state = {...state};}
        else if (token.kind === "close") state = stack.pop()!;
        else if (token.kind === "control") {
          if (token.name === "header" || token.name === "footer") state.part = token.name;
          if (token.name === "pard") {state.part ||= "body"; state.line = 240; state.mult = 1;}
          if (token.name === "sl") state.line = token.parameter!;
          if (token.name === "slmult") state.mult = token.parameter!;
        } else if (token.kind === "byte" && state.part) {
          const value = text.get(state.part) ?? {text: "", lines: []};
          value.text += String.fromCharCode(token.byte);
          value.lines.push(state.line);
          assert.equal(state.mult, sample.rule === "atLeast" && (sample.kind === "body" || state.part !== "body") || state.line < 0 ? 0 : 1);
          text.set(state.part, value);
        }
      }
      for (const part of sample.kind === "body" ? ["body"] : ["header", "footer"]) {
        const value = text.get(part)!;
        assert.ok(value);
        const line = sample.rule === "exact" ? -sample.line : sample.line;
        if (sample.kind === "body") {
          assert.equal(value.text, "First markerBody lineReset markerBody lineResume markerBody line");
          assert.deepEqual(value.lines, [...Array<number>(21).fill(line), ...Array<number>(21).fill(reset), ...Array<number>(22).fill(line)]);
        } else {
          assert.ok(value.text.startsWith(part === "header" ? "HDR Alpha" : "FTR Alpha"));
          assert.ok(value.lines.every(value => value === line));
        }
      }
    } else {
      const pdf = PdfDocument.load(output);
      assert.equal(pdf.pageCount, sample.kind === "body" ? 1 : 3);
      for (let page = 0; page < pdf.pageCount; page++) {
        const glyphs = pdf.getPage(page).evaluateDisplayList().glyphs;
        const rows = new Map<number, (typeof glyphs)[number][]>();
        for (const glyph of glyphs) {
          const y = Math.round((792 - glyph.baselineY) * 100) / 100;
          const row = rows.get(y) ?? []; row.push(glyph); rows.set(y, row);
        }
        if (sample.kind === "body") {
          assert.deepEqual([...rows.keys()], sample.baselines);
          assert.ok(glyphs.every(glyph => glyph.fontSize === sample.size));
          assert.ok(glyphs.every(glyph => [glyph.color.r, glyph.color.g, glyph.color.b].map(c => Math.round(c * 255)).join(",") === "52,102,163"));
          assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "First markerBody lineReset markerBody lineResume markerBody line");
        } else {
          const sorted = [...rows].sort(([a], [b]) => a - b);
          for (const prefix of ["HDR", "FTR"]) {
            const start = sorted.findIndex(([, row]) => row.map(glyph => glyph.unicode).join("").startsWith(prefix));
            assert.ok(start >= 0);
            const story = sorted.slice(start, start + 4);
            assert.equal(story.length, 4);
            for (let at = 1; at < story.length; at++) assert.ok(Math.abs(story[at]![0] - story[at - 1]![0] - sample.pitch!) < 0.002, `${prefix}: ${story.map(([y]) => y)}`);
            assert.ok(story.every(([, row]) => row.every(glyph => glyph.fontSize === sample.size)));
          }
          assert.ok(glyphs.map(glyph => glyph.unicode).join("").includes(`BODY ${page + 1}`));
        }
      }
    }
  } finally {await fs.destroy();}
});

for (const format of ["docx", "rtf", "pdf"] as const)
for (const fixture of ["odt-exact/story-arial-exact-8", "odt-minimum/story-arial-minimum-24", "odt-leading/story-arial-leading-6"])
for (const failure of ["output limit", "cancellation"] as const)
it(`keeps ${fixture} source and existing ${format} output on ${failure}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/${fixture}.odt`, import.meta.url)));
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = Uint8Array.of(1, 2, 3);
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, `/input.${format}`, previous);
    if (failure === "cancellation") controller.abort();
    const command = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", format, "/input.odt"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, `/input.${format}`), previous);
  } finally {await fs.destroy();}
});
