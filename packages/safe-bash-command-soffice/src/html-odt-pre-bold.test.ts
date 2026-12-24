import assert from "node:assert/strict";
import {test} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries} from "./index.js";

const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
type Run = {text: string; bold: boolean};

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
    const weight = (name: string | undefined): string | undefined => {
      const style = styles.get(name);
      if (!style) return undefined;
      const properties = style.children.find(node => node.name === "style:text-properties");
      return (properties && attr(properties, "fo:font-weight")) ?? weight(attr(style, "style:parent-style-name"));
    };
    const isPreformatted = (name: string | undefined): boolean => name === "Preformatted" ||
      !!styles.get(name) && isPreformatted(attr(styles.get(name)!, "style:parent-style-name"));
    const paragraphs = [...elements(content)].filter(node => node.name === "text:p");
    assert.equal(paragraphs.length, expected.length);
    for (const [index, paragraph] of paragraphs.entries()) {
      assert.equal(isPreformatted(attr(paragraph, "text:style-name")), preformatted && index > 0 && index < expected.length - 1);
      const characters: Run[] = [];
      function visit(node: XmlElement, inherited = "normal") {
        const effective = weight(attr(node, "text:style-name")) ?? inherited;
        const append = (text: string) => {for (const character of text) characters.push({text: character, bold: effective === "bold"});};
        if (node.name === "text:s") append(" ".repeat(Number(attr(node, "text:c") ?? 1)));
        if (node.name === "text:tab") append("\t");
        assert.notEqual(node.name, "text:line-break", "PRE source lines remain separate paragraphs");
        for (const part of node.content) {
          if (part.kind === "element") visit(part, effective);
          else if (part.kind === "text" || part.kind === "cdata") append(part.text);
        }
      }
      visit(paragraph);
      assert.deepEqual(characters, expected[index]!.flatMap(run => [...run.text].map(text => ({text, bold: run.bold}))), `paragraph ${index}`);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
  } finally {await fs.destroy();}
}

// Recorded effective ODT weights from @matbee/libreoffice-converter 2.7.2 WASM,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0, pinned assets/fonts.
// Only Target is bold; PRE/P plain controls and surrounding text stay regular.
for (const tag of ["pre", "p"]) for (const bold of [false, true]) {
  test(`HTML ${tag} preserves recorded ODT scoped bold: ${bold}`, async () => {
    await check(`<p>Before</p><${tag}> Alpha ${bold ? "<b>Target</b>" : "Target"} Omega </${tag}><p>After</p>`, [
      [{text: "Before", bold: false}],
      [{text: `${tag === "pre" ? " " : ""}Alpha `, bold: false}, {text: "Target", bold}, {text: ` Omega${tag === "pre" ? " " : ""}`, bold: false}],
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
