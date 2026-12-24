import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import cases from "./html-odt-breaks-cases.json" with {type: "json"};

// Recorded ODT paragraphs from @matbee/libreoffice-converter 2.7.2,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0 with pinned assets/fonts.
// Newlines below represent text:line-break elements, not raw XML whitespace.
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function content(bytes: Uint8Array) {
  return parseXml(decode(readZipArchiveEntries(bytes).get("content.xml")));
}
function text(node: XmlElement): string {
  if (node.name === "text:line-break") return "\n";
  if (node.name === "text:s") return " ".repeat(Number(node.attributes.find(a => a.name === "text:c")?.value ?? 1));
  return node.content.map(part => {
    if (part.kind === "element") return text(part);
    if (part.kind !== "text" && part.kind !== "cdata") return "";
    assert.ok(!part.text.includes("\n"), "line breaks must be editable ODF elements");
    return part.text;
  }).join("");
}
function check(bytes: Uint8Array, sample: typeof cases[number]) {
  const paragraphs = [...elements(content(bytes))].filter(n => n.name === "text:p" || n.name === "text:h");
  assert.deepEqual(paragraphs.map(text), sample.paragraphs);
}

for (const sample of cases) it(`preserves recorded HTML ODT internal breaks: ${sample.name}`, async () => {
  const input = encode(sample.html), original = input.slice(), files = new Map([["/input.html", input]]);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  check(files.get("/input.odt")!, sample);
  assert.deepEqual(input, original);
});

for (const route of ["file", "command"] as const) it(`preserves HTML ODT breaks through ${route}`, async () => {
  const sample = cases.find(c => c.name === "double")!, input = encode(sample.html), original = input.slice();
  const fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "odt", "--outdir", "/output", "/input.htm"];
  const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
  try {
    await writeFuseFile(fs, "/input.htm", input);
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks
    });
    assert.equal(result.exitCode, 0);
    check(await readFuseFile(fs, "/output/input.odt"), sample);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.htm"), original);
  } finally {await fs.destroy();}
});

it("keeps internal breaks inside their styled spans", async () => {
  const files = new Map([["/input.html", encode('<p>Before</p><p>Alpha<b><i><u>&amp;<br>é😀<br>&lt;Beta&gt;</u></i></b>Gamma</p><p>After</p>')]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const root = content(files.get("/input.odt")!);
  const paragraphs = [...elements(root)].filter(n => n.name === "text:p");
  assert.deepEqual(paragraphs.map(text), ["Before", "Alpha&\né😀\n<Beta>Gamma", "After"]);
  const styles = new Map([...elements(root)].filter(n => n.name === "style:style").map(n => [n.attributes.find(a => a.name === "style:name")!.value, n]));
  let breaks = 0;
  function visit(node: XmlElement, inherited: string[]) {
    const style = node.attributes.find(a => a.name === "text:style-name")?.value;
    const properties = style ? [...inherited, ...[...elements(styles.get(style)!)].flatMap(n => n.attributes.map(a => `${a.name}=${a.value}`))] : inherited;
    if (node.name === "text:line-break") {
      breaks++;
      for (const property of ["fo:font-weight=bold", "fo:font-style=italic", "style:text-underline-style=solid"]) assert.ok(properties.includes(property), property);
    }
    for (const child of node.children) visit(child, properties);
  }
  visit(paragraphs[1]!, []);
  assert.equal(breaks, 2);
});

it("retains PRE source lines as paragraphs without inserting literal HTML tags", async () => {
  const files = new Map([["/input.html", encode("<pre>Alpha\n\nBeta</pre>")]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const root = content(files.get("/input.odt")!);
  const paragraphs = [...elements(root)].filter(n => n.name === "text:p");
  assert.deepEqual(paragraphs.map(text), ["Alpha", "", "Beta"]);
  for (const [index, paragraph] of paragraphs.entries()) {
    const name = paragraph.attributes.find(a => a.name === "text:style-name")?.value;
    const style = [...elements(root)].find(n => n.name === "style:style" && n.attributes.some(a => a.name === "style:name" && a.value === name));
    assert.equal(style?.attributes.find(a => a.name === "style:parent-style-name")?.value, "Preformatted");
    assert.equal(style?.children.find(n => n.name === "style:paragraph-properties")?.attributes.find(a => a.name === "fo:margin-bottom")?.value, index === 2 ? "14.15pt" : "0pt");
  }
});
