import assert from "node:assert/strict";
import {test} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries} from "./index.js";

const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
type Run = {text: string; bold?: boolean; italic?: boolean; underline?: boolean};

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
      function visit(node: XmlElement, bold = false, italic = false, underline = false) {
        const name = attr(node, "text:style-name"), weight = property(name, "fo:font-weight"), posture = property(name, "fo:font-style");
        bold = weight === undefined ? bold : weight === "bold";
        italic = posture === undefined ? italic : posture === "italic";
        const decoration = property(name, "style:text-underline-style");
        underline = decoration === undefined ? underline : decoration === "solid";
        const append = (text: string) => {for (const character of text) characters.push({text: character, bold, italic, underline});};
        if (node.name === "text:s") append(" ".repeat(Number(attr(node, "text:c") ?? 1)));
        if (node.name === "text:tab") append("\t");
        assert.notEqual(node.name, "text:line-break", "PRE source lines remain separate paragraphs");
        for (const part of node.content) {
          if (part.kind === "element") visit(part, bold, italic, underline);
          else if (part.kind === "text" || part.kind === "cdata") append(part.text);
        }
      }
      visit(paragraph);
      assert.deepEqual(characters, expected[index]!.flatMap(run => [...run.text].map(text => ({text, bold: run.bold ?? false, italic: run.italic ?? false, underline: run.underline ?? false}))), `paragraph ${index}`);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
  } finally {await fs.destroy();}
}

// Recorded effective ODT emphasis from @matbee/libreoffice-converter 2.7.2 WASM,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0, pinned assets/fonts.
// Only Target has emphasis; PRE/P plain controls and surrounding text stay regular.
for (const tag of ["pre", "p"]) for (const emphasis of ["plain", "bold", "italic", "underline"]) {
  test(`HTML ${tag} preserves recorded ODT scoped emphasis: ${emphasis}`, async () => {
    const target = emphasis === "bold" ? "<b>Target</b>" : emphasis === "italic" ? "<i>Target</i>" : emphasis === "underline" ? "<u>Target</u>" : "Target";
    await check(`<p>Before</p><${tag}> Alpha ${target} Omega </${tag}><p>After</p>`, [
      [{text: "Before", bold: false}],
      [{text: `${tag === "pre" ? " " : ""}Alpha `, bold: false}, {text: "Target", bold: emphasis === "bold", italic: emphasis === "italic", underline: emphasis === "underline"}, {text: ` Omega${tag === "pre" ? " " : ""}`, bold: false}],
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
