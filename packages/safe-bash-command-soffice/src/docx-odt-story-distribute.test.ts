import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import recorded from "./fixtures/docx-odt-story-distribute/wasm.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
function elements(node: XmlElement): XmlElement[] {return [node, ...node.children.flatMap(elements)];}
function text(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  return node.content.map(value => value.kind === "element" ? text(value) : value.kind === "text" ? value.text : "").join("");
}
function fixture(file: string) {
  return new Uint8Array(readFileSync(new URL(`./fixtures/${file}`, import.meta.url)));
}
function inspect(output: Uint8Array, sample: typeof recorded.cases[number]) {
  const entries = readZipArchiveEntries(output);
  for (const [name, bytes] of entries) if (name.endsWith(".xml")) parseXml(decode(bytes));
  // Page-story automatic styles belong to styles.xml, independently of body styles.
  const nodes = elements(parseXml(decode(entries.get("styles.xml"))));
  function properties(name: string | undefined): Record<string, string> {
    const style = nodes.find(node => node.name === "style:style" && attr(node, "style:name") === name);
    if (!style) return {};
    const parent = attr(style, "style:parent-style-name");
    return {...(parent ? properties(parent) : {}), ...Object.fromEntries(style.children.flatMap(node => node.attributes.map(a => [a.name, a.value])))};
  }
  const paragraphs = nodes.filter(node => node.name === `style:${sample.story}`).flatMap(node => node.children.filter(p => p.name === "text:p"));
  const body = elements(parseXml(decode(entries.get("content.xml"))));
  assert.deepEqual(body.filter(node => node.name === "text:p").map(text), ["Body before", "Body after"]);
  assert.equal(paragraphs.length, 3);
  assert.notEqual(attr(paragraphs[0]!, "text:style-name"), attr(paragraphs[1]!, "text:style-name"), "the left reset needs a separate style");
  const actual = paragraphs.map(paragraph => {
    const paragraphProperties = properties(attr(paragraph, "text:style-name"));
    if (paragraphProperties["fo:text-align"] === "justify") assert.equal(paragraphProperties["style:justify-single-word"], "false");
    for (const span of elements(paragraph).filter(node => node.name === "text:span" && text(node))) {
      const run = {...paragraphProperties, ...properties(attr(span, "text:style-name"))};
      assert.equal(run["fo:color"], "#3466a3");
      assert.equal(run["fo:font-size"], "12pt");
      assert.equal(run["fo:font-family"], "Courier New");
    }
    return {text: text(paragraph), properties: {
      "fo:text-align": paragraphProperties["fo:text-align"] === "left" ? "start" : paragraphProperties["fo:text-align"],
      "fo:text-align-last": paragraphProperties["fo:text-align-last"] ?? null,
      "style:justify-single-word": paragraphProperties["style:justify-single-word"] ?? "false"
    }};
  });
  // Last-line justification only applies when the paragraph itself is justified.
  // Writer retains an inert inherited last-line property on a direct left reset.
  assert.deepEqual(actual, sample.paragraphs.map(paragraph => ({...paragraph, properties: {...paragraph.properties,
    "fo:text-align-last": paragraph.properties["fo:text-align"] === "justify" ? paragraph.properties["fo:text-align-last"] : null
  }})));
}

// Expectations were extracted from recorded WASM output, resolving style parents
// in styles.xml. No reference renderer runs in these tests.
for (const sample of recorded.cases) it(`preserves ODT story justification: ${sample.file}`, async () => {
  const input = fixture(sample.file), original = input.slice(), fs = createMemoryFuseFileSystem();
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const scratch = new Set<Parameters<typeof fs.release>[1]>();
  let chunks = 0, stderr = "";
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);},
    async publish(parent: Parameters<NonNullable<typeof fs.publish>>[0], name: Uint8Array, source: AsyncIterable<Uint8Array>, options: Parameters<NonNullable<typeof fs.publish>>[3]) {
      return fs.publish!(parent, name, (async function* () {for await (const bytes of source) {chunks++; assert.ok(bytes.length <= 16384); yield bytes;}})(), options);
    }
  };
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.odt", encode("previous"));
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs: filesystem,
      ...createCommandArguments(["--headless", "--convert-to", "odt:writer8", "--outdir", "/", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {stderr += decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, stderr);
    inspect(await readFuseFile(fs, "/input.odt"), sample);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(input, original);
    assert.ok(chunks);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.odt"]);
  } finally {await fs.destroy();}
});

it("preserves inherited distributed footer alignment through the async map API", async () => {
  const sample = recorded.cases.find(sample => sample.story === "footer" && sample.file.includes("inherited-distribute"))!;
  const input = fixture(sample.file), original = input.slice(), files = new Map([["/input.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/input.odt")!, sample);
  assert.deepEqual(files.get("/input.docx"), original);
});

for (const failure of ["input limit", "output limit", "cancel publication"] as const)
it(`keeps distributed stories and existing output intact on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error(failure);
  const input = fixture("docx-story-distribute/story-alignment-header-Courier-New-inherited-distribute.docx"), sentinel = encode("previous");
  const scratch = new Set<Parameters<typeof fs.release>[1]>();
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {if (failure === "cancel publication") controller.abort(reason); return fs.publish!(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.odt", sentinel);
    await assert.rejects(runSofficeFileCli(["--convert-to", "odt", "/input.docx"], {filesystem, signal: controller.signal,
      limits: failure === "input limit" ? {maxInputBytes: 10} : failure === "output limit" ? {maxOutputBytes: 100} : {},
      stdout: {async write() {}}, stderr: {async write() {}}}), error => failure === "cancel publication" ? error === reason : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), sentinel);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.odt"]);
  } finally {await fs.destroy();}
});
