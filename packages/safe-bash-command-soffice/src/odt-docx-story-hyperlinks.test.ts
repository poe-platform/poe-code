import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {gunzipSync} from "node:zlib";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.localName === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const text = (node: XmlElement) => [...elements(node)].filter(node => node.localName === "t").map(node => node.text).join("");
const recorded = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/odt-docx-story-hyperlinks.json.gz", import.meta.url))).toString()) as {
  cases: {name: string; story: string; font: string; explicitStyle: boolean; input: string; paragraphs: string[];
    links: {text: string; relationship: {Target: string; TargetMode: string; Type: string}}[]}[];
};

async function convert(input: Uint8Array, command = false) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const args = ["--headless", "--convert-to", "docx", "/input.odt"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
    const result = command ? await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io}) :
      await runSofficeFileCli(args, {filesystem: fs, ...io});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.odt"]);
    return readZipArchiveEntries(await readFuseFile(fs, "/input.docx"));
  } finally {await fs.destroy();}
}

function links(parts: Map<string, Uint8Array>, story: string) {
  const document = parseXml(decode(parts.get(`word/${story}1.xml`)));
  const relationships = parts.get(`word/_rels/${story}1.xml.rels`);
  const rels = relationships ? parseXml(decode(relationships)).children : [];
  const nodes = [...elements(document)];
  const links = nodes.filter(node => node.localName === "hyperlink").map(node => {
    const rel = rels.find(rel => attr(rel, "Id") === attr(node, "id"));
    assert.ok(rel, "hyperlink must resolve in its own story part");
    return {text: text(node), relationship: {Target: attr(rel, "Target"), TargetMode: attr(rel, "TargetMode"), Type: attr(rel, "Type")}};
  });
  assert.equal(rels.length, links.length, "no unused story relationships");
  return {nodes, links};
}

// The 36 recorded WASM cases include two story types, three fonts, HTTPS,
// mailto and nonclickable controls, with and without an explicit LinkPlain style.
for (const reference of recorded.cases) it(`preserves ODT story links: ${reference.name}`, async () => {
  const parts = await convert(new Uint8Array(Buffer.from(reference.input, "base64")));
  const actual = links(parts, reference.story);
  assert.deepEqual(actual.links, reference.links.map(({text, relationship}) => ({text, relationship: {
    Target: relationship.Target, TargetMode: relationship.TargetMode, Type: relationship.Type
  }})));
  assert.deepEqual(actual.nodes.filter(node => node.localName === "p").map(text), reference.paragraphs);
  const body = parseXml(decode(parts.get("word/document.xml")));
  assert.equal(text(body), "Body markerNext paragraph");
  assert.ok(![...elements(body)].some(node => node.localName === "hyperlink"));
  assert.ok(!parseXml(decode(parts.get("word/_rels/document.xml.rels"))).children.some(node => attr(node, "Type")?.endsWith("/hyperlink")));
  for (const run of actual.nodes.filter(node => node.localName === "r")) {
    const properties = [...elements(run)];
    assert.equal(attr(properties.find(node => node.localName === "rFonts")!, "ascii"), reference.font);
    assert.equal(attr(properties.find(node => node.localName === "sz")!, "val"), "36");
    if (reference.explicitStyle) {
      assert.equal(attr(properties.find(node => node.localName === "color")!, "val"), "3466A3");
      assert.equal(attr(properties.find(node => node.localName === "u")!, "val"), "none");
    }
  }
});

const target = 'https://example.com/' + "é".repeat(17000) + '?a=1&literal=&amp;"';
function scopedInput() {
  const parts = readZipArchiveEntries(new Uint8Array(Buffer.from(recorded.cases[0]!.input, "base64")));
  const uri = target.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
  const paragraph = `<text:p text:style-name="Base">Before <text:a text:style-name="LinkPlain" xlink:href="${uri}">Open <text:span>target</text:span><text:s/><text:span text:style-name="LinkPlain">now</text:span></text:a><text:a text:style-name="LinkPlain" xlink:href="mailto:reviewer@example.com">Review</text:a><text:a xlink:href="${uri}"/><text:a>Missing</text:a><text:a xlink:href="">Empty</text:a> After</text:p>`;
  const styles = decode(parts.get("styles.xml"));
  const start = styles.indexOf("<style:header>"), end = styles.indexOf("</style:header>") + "</style:header>".length;
  parts.set("styles.xml", encode(styles.slice(0, start) + `<style:header>${paragraph}</style:header><style:footer>${paragraph}</style:footer>` + styles.slice(end)));
  return createStoredZipArchive(Object.fromEntries(parts));
}

it("preserves nested runs, adjacent link scopes and long escaped targets in both stories through the command", async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => {throw new Error("Links must not be fetched");});
  const parts = await convert(scopedInput(), true);
  for (const story of ["header", "footer"]) {
    const actual = links(parts, story);
    assert.deepEqual(actual.links.map(link => [link.text, link.relationship.Target]), [["Open target now", target], ["Review", "mailto:reviewer@example.com"]]);
    assert.equal(actual.nodes.filter(node => node.localName === "p").map(text).join(""), "Before Open target nowReviewMissingEmpty After");
  }
  assert.equal(fetch.mock.callCount(), 0);
});

for (const mode of ["output limit", "publish", "cancel"] as const) it(`preserves source and existing output on story link ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = scopedInput(), previous = encode("previous DOCX");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.docx", previous);
    const filesystem = new Proxy(fs, {get(target, key) {
      if (key === "publish") return async (...args: Parameters<NonNullable<typeof fs.publish>>) => {
        if (mode === "publish") throw failure;
        const [parent, name, source, options] = args;
        return target.publish!(parent, name, (async function* () {
          for await (const bytes of source) {
            assert.ok(bytes.length <= 16384);
            if (mode === "cancel") controller.abort(failure);
            yield bytes;
          }
        })(), options);
      };
      const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
    }});
    await assert.rejects(runSofficeFileCli(["--convert-to", "docx", "/input.odt"], {filesystem, signal: controller.signal,
      limits: mode === "output limit" ? {maxOutputBytes: 100} : {}, stdout: {async write() {}}, stderr: {async write() {}}
    }), error => mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.odt"]);
  } finally {await fs.destroy();}
});
