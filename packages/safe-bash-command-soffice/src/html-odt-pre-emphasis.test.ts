import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli} from "./index.js";

const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
type Run = {text: string; bold?: boolean; italic?: boolean; underline?: boolean; strike?: boolean; uri?: string | undefined};

async function check(html: string, expected: Run[][], preformatted: boolean) {
  const fs = createMemoryFuseFileSystem(), input = new TextEncoder().encode(html);
  try {
    await writeFuseFile(fs, "/input.html", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "odt", "--outdir", "/output", "/input.html"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    const parts = readZipArchiveEntries(await readFuseFile(fs, "/output/input.odt"));
    const content = parseXml(new TextDecoder().decode(parts.get("content.xml")));
    const styles = new Map([...elements(parseXml(new TextDecoder().decode(parts.get("styles.xml")))), ...elements(content)]
      .filter(node => node.name === "style:style").map(node => [attr(node, "style:name"), node]));
    const property = (name: string | undefined, attribute: string): string | undefined => {
      const style = styles.get(name);
      if (!style) return undefined;
      const properties = style.children.find(node => node.name === "style:text-properties");
      return (properties && attr(properties, attribute)) ?? property(attr(style, "style:parent-style-name"), attribute);
    };
    const isPreformatted = (name: string | undefined): boolean => name === "Preformatted" ||
      !!styles.get(name) && isPreformatted(attr(styles.get(name)!, "style:parent-style-name"));
    const paragraphs = [...elements(content)].filter(node => node.name === "text:p");
    assert.equal(paragraphs.length, expected.length);
    for (const [index, paragraph] of paragraphs.entries()) {
      assert.equal(isPreformatted(attr(paragraph, "text:style-name")), preformatted && index > 0 && index < expected.length - 1);
      const characters: Run[] = [];
      function visit(node: XmlElement, bold = false, italic = false, underline = false, strike = false, uri?: string) {
        if (node.name === "text:a") {
          assert.equal(uri, undefined, "hyperlinks must not nest");
          assert.equal(attr(node, "xlink:type"), "simple");
          uri = attr(node, "xlink:href");
          assert.ok(uri, "hyperlinks retain their destination");
        }
        const name = attr(node, "text:style-name"), weight = property(name, "fo:font-weight"), posture = property(name, "fo:font-style");
        bold = weight === undefined ? bold : weight === "bold";
        italic = posture === undefined ? italic : posture === "italic";
        const decoration = property(name, "style:text-underline-style");
        underline = decoration === undefined ? underline : decoration === "solid";
        const lineThrough = property(name, "style:text-line-through-style");
        strike = lineThrough === undefined ? strike : lineThrough === "solid";
        if (strike) assert.equal(property(name, "style:text-line-through-type") ?? "single", "single");
        const append = (text: string) => {for (const character of text) characters.push({text: character, bold, italic, underline, strike, uri});};
        if (node.name === "text:s") append(" ".repeat(Number(attr(node, "text:c") ?? 1)));
        if (node.name === "text:tab") append("\t");
        assert.notEqual(node.name, "text:line-break", "PRE source lines remain separate paragraphs");
        for (const part of node.content) {
          if (part.kind === "element") visit(part, bold, italic, underline, strike, uri);
          else if (part.kind === "text" || part.kind === "cdata") append(part.text);
        }
      }
      visit(paragraph);
      assert.deepEqual(characters, expected[index]!.flatMap(run => [...run.text].map(text => ({text, bold: run.bold ?? false, italic: run.italic ?? false, underline: run.underline ?? false, strike: run.strike ?? false, uri: run.uri}))), `paragraph ${index}`);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
  } finally {await fs.destroy();}
}

// Recorded text:a destinations/labels from @matbee/libreoffice-converter 2.7.2 WASM,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0, pinned assets/fonts. Archive SHA-256:
// 7b58e8a399f3580b2f555835a0a276ec4eb458bee54a86668ba2e453a3c9b5ef.
for (const tag of ["pre", "p"]) test(`HTML ${tag} preserves recorded ODT scoped hyperlink`, async () => {
  const uri = "https://example.org/document#section";
  await check(`<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><p>Before</p><${tag}> Alpha <a href="${uri}">Target</a> Omega </${tag}><p>After</p></body></html>`, [
    [{text: "Before"}],
    [{text: `${tag === "pre" ? " " : ""}Alpha `}, {text: "Target", uri, underline: true}, {text: ` Omega${tag === "pre" ? " " : ""}`}],
    [{text: "After"}]
  ], tag === "pre");
});

test("HTML PRE ODT scopes links across literal whitespace, entities, source lines, and nested styles", async () => {
  const uri = 'https://example.org/report?q="A&B"#section';
  await check('<p>Before</p><pre> Same<a href="https://example.org/report?q=&quot;A&amp;B&quot;#section">  &amp;é😀\t\n\nSame<b><i><s>Styled</s></i></b></a> Same<a href="https://example.org/other">Same</a> Same </pre><p>After</p>', [
    [{text: "Before"}],
    [{text: " Same"}, {text: "  &é😀     ", uri, underline: true}],
    [],
    [{text: "Same", uri, underline: true}, {text: "Styled", uri, bold: true, italic: true, strike: true, underline: true}, {text: " Same"}, {text: "Same", uri: "https://example.org/other", underline: true}, {text: " Same "}],
    [{text: "After"}]
  ], true);
});

test("HTML PRE ODT retains adjacent destinations with regular serif labels", async () => {
  await check('<p>Before</p><pre style="font-family:Times New Roman">Same<a href="https://example.org/first" style="text-decoration:none">Same</a><a href="https://example.org/second" style="text-decoration:none">Same</a>Same</pre><p>After</p>', [
    [{text: "Before"}],
    [{text: "Same"}, {text: "Same", uri: "https://example.org/first"}, {text: "Same", uri: "https://example.org/second"}, {text: "Same"}],
    [{text: "After"}]
  ], true);
});

test("HTML PRE ODT reread keeps the clickable destination on its label only", async () => {
  const uri = "https://example.org/document#section";
  const files = new Map([["/input.html", new TextEncoder().encode(`<p>Before</p><pre> Alpha <a href="${uri}">Target</a> Omega </pre><p>After</p>`)]]);
  for (const [source, target] of [["html", "odt"], ["odt", "pdf"]] as const) {
    const result = await runSofficeCli(["--convert-to", target, `/input.${source}`], files);
    assert.equal(result.exitCode, 0, result.stderr);
  }
  const display = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList();
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "Before Alpha Target Omega After");
  assert.deepEqual(display.annotations.map(annotation => annotation.uri), [uri]);
  assert.deepEqual(display.annotations.map(annotation => display.glyphs.filter(glyph => {
    const x = (glyph.bbox[0] + glyph.bbox[2]) / 2, y = (glyph.bbox[1] + glyph.bbox[3]) / 2;
    return x > annotation.rect[0] && x < annotation.rect[2] && y > annotation.rect[1] && y < annotation.rect[3];
  }).map(glyph => glyph.unicode).join("")), ["Target"]);
});

// Recorded effective ODT emphasis from @matbee/libreoffice-converter 2.7.2 WASM,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0, pinned assets/fonts.
// Only Target has emphasis; PRE/P plain controls and surrounding text stay regular.
for (const tag of ["pre", "p"]) for (const emphasis of ["plain", "bold", "italic", "underline", "strike"]) {
  test(`HTML ${tag} preserves recorded ODT scoped emphasis: ${emphasis}`, async () => {
    const target = emphasis === "bold" ? "<b>Target</b>" : emphasis === "italic" ? "<i>Target</i>" : emphasis === "underline" ? "<u>Target</u>" : emphasis === "strike" ? "<s>Target</s>" : "Target";
    await check(`<p>Before</p><${tag}> Alpha ${target} Omega </${tag}><p>After</p>`, [
      [{text: "Before", bold: false}],
      [{text: `${tag === "pre" ? " " : ""}Alpha `, bold: false}, {text: "Target", bold: emphasis === "bold", italic: emphasis === "italic", underline: emphasis === "underline", strike: emphasis === "strike"}, {text: ` Omega${tag === "pre" ? " " : ""}`, bold: false}],
      [{text: "After", bold: false}]
    ], tag === "pre");
  });
}

test("HTML PRE ODT scopes bold across source lines, whitespace, entities, and nested resets", async () => {
  await check('<p>Before</p><pre> A<strong>  &amp;é😀\n\nB<span style="font-weight:normal"> C </span>D</strong> E </pre><p>After</p>', [
    [{text: "Before", bold: false}],
    [{text: " A", bold: false}, {text: "  &é😀", bold: true}],
    [],
    [{text: "B", bold: true}, {text: " C ", bold: false}, {text: "D", bold: true}, {text: " E ", bold: false}],
    [{text: "After", bold: false}]
  ], true);
});

test("HTML PRE ODT retains scoped CSS bold with the default serif family", async () => {
  await check('<p>Before</p><pre style="font-family:Times New Roman">A<span style="font-weight:bold">B</span>C</pre><p>After</p>', [
    [{text: "Before", bold: false}],
    [{text: "A", bold: false}, {text: "B", bold: true}, {text: "C", bold: false}],
    [{text: "After", bold: false}]
  ], true);
});

test("HTML PRE ODT scopes italic across source lines, whitespace, entities, and nested resets", async () => {
  await check('<p>Before</p><pre> A<em>  &amp;é😀\n\nB<span style="font-style:normal"> C </span><b>D</b></em> E </pre><p>After</p>', [
    [{text: "Before"}],
    [{text: " A"}, {text: "  &é😀", italic: true}],
    [],
    [{text: "B", italic: true}, {text: " C "}, {text: "D", bold: true, italic: true}, {text: " E "}],
    [{text: "After"}]
  ], true);
});

test("HTML PRE ODT retains scoped CSS italic with the default serif family", async () => {
  await check('<p>Before</p><pre style="font-family:Times New Roman">A<span style="font-style:italic">B</span>C</pre><p>After</p>', [
    [{text: "Before"}],
    [{text: "A"}, {text: "B", italic: true}, {text: "C"}],
    [{text: "After"}]
  ], true);
});

test("HTML PRE ODT scopes underline across source lines, whitespace, entities, and nested resets", async () => {
  await check('<p>Before</p><pre> A<u>  &amp;é😀\n\nB<span style="text-decoration:none"> C </span><b><i>D</i></b></u> E </pre><p>After</p>', [
    [{text: "Before"}],
    [{text: " A"}, {text: "  &é😀", underline: true}],
    [],
    [{text: "B", underline: true}, {text: " C "}, {text: "D", bold: true, italic: true, underline: true}, {text: " E "}],
    [{text: "After"}]
  ], true);
});

test("HTML PRE ODT retains scoped CSS underline with the default serif family", async () => {
  await check('<p>Before</p><pre style="font-family:Times New Roman">A<span style="text-decoration:underline">B</span>C</pre><p>After</p>', [
    [{text: "Before"}],
    [{text: "A"}, {text: "B", underline: true}, {text: "C"}],
    [{text: "After"}]
  ], true);
});

test("HTML PRE ODT scopes strike across source lines, whitespace, entities, and nested resets", async () => {
  await check('<p>Before</p><pre> A<s>  &amp;é😀\n\nB<span style="text-decoration:none"> C </span><b><i><u>D</u></i></b></s> E <u>F</u> </pre><p>After</p>', [
    [{text: "Before"}],
    [{text: " A"}, {text: "  &é😀", strike: true}],
    [],
    [{text: "B", strike: true}, {text: " C "}, {text: "D", bold: true, italic: true, underline: true, strike: true}, {text: " E "}, {text: "F", underline: true}, {text: " "}],
    [{text: "After"}]
  ], true);
});

test("HTML PRE ODT retains scoped CSS strike with the default serif family", async () => {
  await check('<p>Before</p><pre style="font-family:Times New Roman">A<span style="text-decoration:line-through">B</span>C</pre><p>After</p>', [
    [{text: "Before"}],
    [{text: "A"}, {text: "B", strike: true}, {text: "C"}],
    [{text: "After"}]
  ], true);
});

for (const failure of ["input limit", "output limit", "cancel"] as const) test(`HTML PRE ODT styled link preserves source and previous output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), input = new TextEncoder().encode('<pre> Alpha <a href="https://example.org/document#section"><s>Target</s></a> Omega </pre>');
  const previous = new TextEncoder().encode("previous output"), controller = new AbortController(), reason = new Error("stop PRE conversion");
  try {
    await writeFuseFile(fs, "/input.html", input);
    await mkdirFusePath(fs, "/output");
    await writeFuseFile(fs, "/output/input.odt", previous);
    const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "odt", "--outdir", "/output", "/input.html"]),
      signal: controller.signal, stdin: toByteSource(""),
      stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}, stderr: {async write() {}}}),
    error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    assert.deepEqual(await readFuseFile(fs, "/output/input.odt"), previous);
  } finally {await fs.destroy();}
});
