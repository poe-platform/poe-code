import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { tokenizeRtf } from "safe-bash-command-unrtf";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";
import recorded from "./fixtures/odt-story-hard-breaks.json" with {type: "json"};

const inputs = readZipArchiveEntries(new Uint8Array(await readFile(new URL("./fixtures/odt-story-hard-breaks.zip", import.meta.url))));
function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attribute = (node: XmlElement | undefined, name: string) => node?.attributes.find(attr => attr.localName === name)?.value;

for (const sample of recorded.cases) it(`retains recorded WASM story hard breaks: ${sample.name} to ${sample.format}`, async () => {
  const source = inputs.get(sample.name + ".odt")!;
  assert.equal(createHash("sha256").update(source).digest("hex"), sample.inputSha256);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", source);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", sample.format, "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), source);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", `input.${sample.format}`].sort());
    const output = await readFuseFile(fs, `/input.${sample.format}`);
    if (sample.format === "docx") {
      const parts = readZipArchiveEntries(output);
      for (const story of sample.stories) {
        const root = parseXml(new TextDecoder().decode(parts.get(`word/${story.kind}1.xml`)));
        const paragraphs = root.children.filter(node => node.localName === "p");
        assert.deepEqual(paragraphs.map(p => [...elements(p)].filter(n => n.localName === "t" || n.localName === "br").map(n => n.localName === "br" ? "\n" : n.text).join("")), story.paragraphs.map(p => p.text));
        for (const [index, p] of paragraphs.entries()) {
          const expected = story.paragraphs[index]!;
          const mark = p.children.find(n => n.localName === "pPr")?.children.find(n => n.localName === "rPr");
          assert.equal(attribute(mark?.children.find(n => n.localName === "rFonts"), "ascii"), expected.family, "paragraph-mark family");
          assert.equal(Number(attribute(mark?.children.find(n => n.localName === "sz"), "val")) / 2, expected.size, "paragraph-mark size");
          for (const run of p.children.filter(n => n.localName === "r")) {
            const properties = run.children.find(n => n.localName === "rPr");
            assert.equal(attribute(properties?.children.find(n => n.localName === "rFonts"), "ascii"), expected.family);
            assert.equal(Number(attribute(properties?.children.find(n => n.localName === "sz"), "val")) / 2, expected.size);
            assert.equal(attribute(properties?.children.find(n => n.localName === "color"), "val"), expected.color);
          }
        }
      }
      const body = parseXml(new TextDecoder().decode(parts.get("word/document.xml")));
      assert.deepEqual([...elements(body)].filter(n => n.localName === "p").map(p => [...elements(p)].filter(n => n.localName === "t").map(n => n.text).join("")), ["Body marker", "Next paragraph"]);
    } else {
      // Alignment and break structure were independently recorded from WASM
      // RTF-to-DOCX rereads, including every nonempty repeated story part.
      const stories = new Map<string, {text: string; alignment: string}[]>();
      let depth = 0, storyDepth = 0, paragraph = "", alignment = "left";
      let paragraphs: {text: string; alignment: string}[] | undefined;
      const alignments: string[] = [];
      for await (const token of tokenizeRtf(toByteSource(output), {signal: new AbortController().signal})) {
        if (token.kind === "open") {depth++; alignments.push(alignment);}
        if (token.kind === "control") {
          if (token.name === "pard" || token.name === "ql") alignment = "left";
          if (token.name === "qc") alignment = "center";
          if (token.name === "qr") alignment = "right";
        }
        if (token.kind === "control" && (token.name === "header" || token.name === "footer")) {
          paragraphs = []; stories.set(token.name, paragraphs); storyDepth = depth;
        } else if (paragraphs) {
          if (token.kind === "byte") paragraph += String.fromCharCode(token.byte);
          if (token.kind === "control" && token.name === "line") paragraph += "\n";
          if (token.kind === "control" && token.name === "par") {paragraphs.push({text: paragraph, alignment}); paragraph = "";}
        }
        if (token.kind === "close") {
          if (depth === storyDepth) {assert.equal(paragraph, ""); paragraphs = undefined; storyDepth = 0;}
          alignment = alignments.pop()!;
          depth--;
        }
      }
      assert.equal(depth, 0);
      assert.deepEqual([...stories], sample.stories.map(story => [story.kind, story.paragraphs.map(p => {
        assert.ok("alignment" in p, "recorded RTF paragraph alignment");
        return {text: p.text, alignment: p.alignment};
      })]));
    }
  } finally {await fs.destroy();}
});

for (const format of ["docx", "rtf"]) it(`keeps inherited paragraph fonts on empty and trailing story lines in ${format}`, async () => {
  const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
  const source = createStoredZipArchive({
    "content.xml": new TextEncoder().encode(`<office:document-content ${ns}><office:body><office:text><text:p>Body</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": new TextEncoder().encode(`<office:document-styles ${ns}><office:styles>
      <style:style style:name="Base" style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="18pt"/></style:style>
      <style:style style:name="Child" style:family="paragraph" style:parent-style-name="Base"/>
      <style:style style:name="Tiny" style:family="text"><style:text-properties fo:font-family="Courier New" fo:font-size="9pt" fo:font-weight="bold"/></style:style>
      <style:style style:name="Empty" style:family="paragraph"><style:text-properties fo:font-family="Courier New" fo:font-size="24pt" fo:font-weight="bold" fo:font-style="italic"/></style:style>
      </office:styles><office:master-styles><style:master-page style:name="Standard">${["header", "footer"].map(kind => `<style:${kind}><text:p text:style-name="Child"><text:line-break/>A<text:span text:style-name="Tiny">B<text:line-break/>C<text:line-break/></text:span></text:p><text:p text:style-name="Empty"/></style:${kind}>`).join("")}</style:master-page></office:master-styles></office:document-styles>`)
  });
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", source);
    let diagnostic = "";
    const result = await runSofficeFileCli(["--convert-to", format, "/input.odt"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), source);
    const output = await readFuseFile(fs, `/input.${format}`);
    if (format === "docx") {
      const parts = readZipArchiveEntries(output);
      for (const kind of ["header", "footer"]) {
        const paragraphs = parseXml(new TextDecoder().decode(parts.get(`word/${kind}1.xml`))).children;
        assert.deepEqual(paragraphs.map(p => [...elements(p)].filter(n => n.localName === "t" || n.localName === "br").map(n => n.localName === "br" ? "\n" : n.text).join("")), ["\nAB\nC\n", ""]);
        assert.deepEqual(paragraphs.map(p => {
          const mark = p.children.find(n => n.localName === "pPr")?.children.find(n => n.localName === "rPr");
          return [attribute(mark?.children.find(n => n.localName === "rFonts"), "ascii"), attribute(mark?.children.find(n => n.localName === "sz"), "val"), attribute(mark?.children.find(n => n.localName === "b"), "val"), attribute(mark?.children.find(n => n.localName === "i"), "val")];
        }), [["Arial", "36", "0", "0"], ["Courier New", "48", "1", "1"]]);
        const runs = paragraphs[0]!.children.filter(n => n.localName === "r");
        assert.deepEqual(runs.flatMap(run => {
          const props = run.children.find(n => n.localName === "rPr");
          return run.children.filter(n => n.localName === "br").map(() => [attribute(props?.children.find(n => n.localName === "rFonts"), "ascii"), attribute(props?.children.find(n => n.localName === "sz"), "val")]);
        }), [["Arial", "36"], ["Courier New", "18"], ["Courier New", "18"]]);
      }
    } else {
      let depth = 0, storyDepth = 0, size = 0, font = 0, bold = 0, italic = 0;
      const marks: number[][] = [], breaks: number[][] = [];
      for await (const token of tokenizeRtf(toByteSource(output), {signal: new AbortController().signal})) {
        if (token.kind === "open") depth++;
        if (token.kind === "control") {
          if (token.name === "header" || token.name === "footer") storyDepth = depth;
          if (storyDepth) {
            if (token.name === "fs") size = token.parameter!;
            if (token.name === "f") font = token.parameter!;
            if (token.name === "b") bold = token.parameter ?? 1;
            if (token.name === "i") italic = token.parameter ?? 1;
            if (token.name === "par") marks.push([font, size, bold, italic]);
            if (token.name === "line") breaks.push([font, size]);
          }
        }
        if (token.kind === "close") {if (depth === storyDepth) storyDepth = 0; depth--;}
      }
      assert.deepEqual(marks, [[0, 36, 0, 0], [2, 48, 1, 1], [0, 36, 0, 0], [2, 48, 1, 1]]);
      assert.deepEqual(breaks, [[0, 36], [2, 18], [2, 18], [0, 36], [2, 18], [2, 18]]);
    }
  } finally {await fs.destroy();}
});

for (const format of ["docx", "rtf"]) for (const failure of ["cancellation", "output-limit", "story-limit"]) it(`preserves source and destination on hard-break ${format} ${failure}`, async () => {
  const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"';
  const source = createStoredZipArchive({
    "content.xml": new TextEncoder().encode(`<office:document-content ${ns}><office:body><office:text><text:p>Body</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": new TextEncoder().encode(`<office:document-styles ${ns}><office:master-styles><style:master-page style:name="Standard"><style:header><text:p>A${"<text:line-break/>".repeat(failure === "story-limit" ? 512 : 2)}</text:p></style:header></style:master-page></office:master-styles></office:document-styles>`)
  });
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = new TextEncoder().encode("previous output");
  try {
    await writeFuseFile(fs, "/input.odt", source); await writeFuseFile(fs, `/input.${format}`, previous);
    const operation = runSofficeFileCli(["--convert-to", format, "/input.odt"], {
      filesystem: fs, signal: controller.signal, limits: failure === "output-limit" ? {maxOutputBytes: 10} : {},
      inputBudget: {check() {if (failure === "cancellation") setTimeout(() => controller.abort(), 0);}},
      stdout: {async write() {}}, stderr: {async write() {}}
    });
    if (failure === "story-limit") assert.equal((await operation).exitCode, 1);
    else await assert.rejects(operation, failure === "output-limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), source);
    assert.deepEqual(await readFuseFile(fs, `/input.${format}`), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", `input.${format}`].sort());
  } finally {await fs.destroy();}
});
