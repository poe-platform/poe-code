import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries} from "./index.js";
import {odtLength} from "./odt-length.js";
import cases from "./html-odt-pre-cases.json" with {type: "json"};

// Recorded ODT output from @matbee/libreoffice-converter 2.7.2 WASM,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0 with pinned fonts/assets.
// Source LF creates a PRE paragraph; soft wraps and ordinary P/BR do not.
// Inline formatting and default font metrics are separate compatibility cases.
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.name === "text:line-break") return "\n";
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" || part.kind === "cdata" ? part.text : "").join("");
}

for (const sample of cases) test(`HTML PRE ODT matches recorded Writer paragraphs: ${sample.name}`, async () => {
  const input = new TextEncoder().encode(sample.html), fs = createMemoryFuseFileSystem();
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  try {
    await writeFuseFile(fs, "/input.html", input);
    for (const [source, target] of [["/input.html", "odt"], ["/output/input.odt", "txt"]] as const) {
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", target, "--outdir", "/output", source]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
      assert.equal(result.exitCode, 0);
    }
    const parts = readZipArchiveEntries(await readFuseFile(fs, "/output/input.odt"));
    const content = parseXml(new TextDecoder().decode(parts.get("content.xml")));
    const styles = new Map([...elements(parseXml(new TextDecoder().decode(parts.get("styles.xml")))), ...elements(content)]
      .filter(node => node.name === "style:style").map(node => [attr(node, "style:name"), node]));
    const resolve = (name: string | undefined, property: string): string | undefined => {
      const style = styles.get(name);
      if (!style) return undefined;
      const props = style.children.find(node => node.name === "style:paragraph-properties");
      return (props && attr(props, property)) ?? resolve(attr(style, "style:parent-style-name"), property);
    };
    const preformatted = (name: string | undefined): boolean => name === "Preformatted" ||
      !!styles.get(name) && preformatted(attr(styles.get(name)!, "style:parent-style-name"));
    const paragraphs = [...elements(content)].filter(node => node.name === "text:p");
    assert.deepEqual(paragraphs.map(text), sample.paragraphs.map(paragraph => paragraph.text));
    for (const [index, paragraph] of paragraphs.entries()) {
      const expected = sample.paragraphs[index]!, name = attr(paragraph, "text:style-name");
      assert.equal(preformatted(name), expected.preformatted, `paragraph ${index} keeps its PRE style, including empty lines`);
      if (expected.preformatted) assert.ok(![...elements(paragraph)].some(node => node.name === "text:line-break"));
      for (const [property, value] of Object.entries("properties" in expected ? expected.properties : {})) {
        const actual = resolve(name, property);
        // These recorded inputs are LTR: Writer's start/end equals left/right.
        if (property === "fo:text-align") assert.equal(actual ?? "left", value === "end" ? "right" : value === "start" || !value ? "left" : value);
        else assert.ok(Math.abs(odtLength(actual ?? "0pt") - odtLength(value ?? "0pt")) < 0.03, `paragraph ${index}: ${property}`);
      }
    }
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output/input.txt")), sample.paragraphs.map(paragraph => paragraph.text).join("\n") + "\n");
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
  } finally {await fs.destroy();}
});
