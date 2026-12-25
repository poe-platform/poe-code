import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const directions = ["btLr", "tbRl", "lrTb", "tbRlV", "lrTbV", "tbLrV"];
const cases = [
  ["Absent", "", undefined],
  ["Empty", '<w:eastAsianLayout/>', undefined],
  ["IdOnly", '<w:eastAsianLayout w:id="1"/>', undefined],
  ["CompressOnly", '<w:eastAsianLayout w:vertCompress="0"/>', undefined],
  ["RotationOff", '<w:eastAsianLayout w:vert="0"/>', undefined],
  ["BracketsOnly", '<w:eastAsianLayout w:combineBrackets="none"/>', "none"],
  ["On", '<w:eastAsianLayout w:combine="1"/>', "lines"],
  ["Off", '<w:eastAsianLayout w:combine="0"/>', "none"],
  ["Inherited", '<w:rStyle w:val="OnChild"/>', "lines"],
  ["InheritedWithEmpty", '<w:rStyle w:val="OnChild"/><w:eastAsianLayout/>', "lines"],
  ["InheritedWithRotation", '<w:rStyle w:val="OnChild"/><w:eastAsianLayout w:vert="0"/>', "lines"],
  ["DirectReset", '<w:rStyle w:val="OnChild"/><w:eastAsianLayout w:combine="0"/>', "none"],
  ["InheritedReset", '<w:rStyle w:val="OffChild"/>', "none"],
  ["Neighbor", "", undefined]
] as const;
function fixture(modes: string[], heights: number[]) {
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:tbl><w:tblGrid>${modes.map(() => '<w:gridCol w:w="1200"/>').join("")}</w:tblGrid>${heights.map(height => `<w:tr><w:trPr><w:trHeight w:val="${height}" w:hRule="exact"/></w:trPr>${modes.map(mode => `<w:tc><w:tcPr><w:textDirection w:val="${mode}"/></w:tcPr><w:p>${cases.map(([text, properties]) => `<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/>${properties}</w:rPr><w:t>${text}</w:t></w:r>`).join("")}</w:p></w:tc>`).join("")}</w:tr>`).join("")}</w:tbl></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}><w:style w:type="character" w:styleId="On"><w:rPr><w:eastAsianLayout w:combine="1"/></w:rPr></w:style><w:style w:type="character" w:styleId="OnChild"><w:basedOn w:val="On"/></w:style><w:style w:type="character" w:styleId="Off"><w:basedOn w:val="On"/><w:rPr><w:eastAsianLayout w:combine="0"/></w:rPr></w:style><w:style w:type="character" w:styleId="OffChild"><w:basedOn w:val="Off"/></w:style></w:styles>`)
  });
}
function verify(output: Uint8Array, modes: string[], heights: number[]) {
  const parts = readZipArchiveEntries(output);
  const content = [...elements(parseXml(decode(parts.get("content.xml"))))];
  const nodes = [...content, ...elements(parseXml(decode(parts.get("styles.xml"))))];
  const style = (node: XmlElement) => nodes.find(style => style.localName === "style" && attr(style, "name") === attr(node, "style-name"))!;
  const cells = content.filter(node => node.localName === "table-cell");
  assert.equal(cells.length, modes.length * heights.length);
  for (const [index, cell] of cells.entries()) {
    const mode = modes[index % modes.length];
    assert.equal(attr(style(cell).children[0]!, "writing-mode"), mode === "btLr" ? "bt-lr" : mode === "tbRl" || mode === "tbRlV" ? "tb-rl" : undefined);
    const spans = [...elements(cell)].filter(node => node.localName === "span" && !node.children.some(child => child.localName === "span"));
    // Recorded WASM 2.7.2: absent and explicit none rotate btLr glyphs in
    // opposite directions. Omitting every false value breaks the off controls.
    assert.deepEqual(spans.flatMap(span => {
      let combine: string | undefined;
      const ancestors = [...elements(cell)].filter(node => node.localName === "span" && [...elements(node)].includes(span)).reverse();
      for (const ancestor of ancestors) {
        let definition: XmlElement | undefined = style(ancestor);
        while (definition && combine === undefined) {
          const properties = definition.children.find(node => node.localName === "text-properties");
          if (properties) combine = attr(properties, "text-combine");
          const parent = attr(definition, "parent-style-name");
          definition = parent ? nodes.find(node => node.localName === "style" && attr(node, "name") === parent) : undefined;
        }
      }
      return [...span.text].map(character => [character, combine]);
    }), cases.flatMap(([text, , combine]) => [...text].map(character => [character, combine])));
    for (const span of spans) {
      const properties = style(span).children[0]!;
      assert.equal(attr(properties, "font-family"), "Arial");
      assert.equal(attr(properties, "font-size"), "12pt");
    }
  }
  assert.deepEqual(content.filter(node => node.localName === "table-row-properties").map(node => attr(node, "row-height")), heights.map(height => `${height / 20}pt`));
  assert.equal(content.filter(node => node.localName === "image").length, 0);
}
it("keeps absent, enabled and disabled combine distinct across editable cell writing modes", async () => {
  const input = fixture(directions, [800, 1600]), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  verify(files.get("/source.odt")!, directions, [800, 1600]);
  assert.deepEqual(input, original);
});
for (const route of ["file", "command"] as const) it(`retains combine presence through the ${route} route`, async () => {
  const fs = createMemoryFuseFileSystem(), input = fixture(["btLr"], [800]);
  try {
    await writeFuseFile(fs, "/source.docx", input);
    const args = ["--convert-to", "odt", "/source.docx"];
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr
    });
    assert.equal(result.exitCode, 0);
    verify(await readFuseFile(fs, "/source.odt"), ["btLr"], [800]);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await fs.destroy();}
});
