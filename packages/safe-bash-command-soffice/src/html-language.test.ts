import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./html-language-cases.json" with {type: "json"};

import cssRecorded from "./html-css-language-cases.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
type Languages = {val: string; eastAsia: string; bidi: string};
// Recorded reference defaults. Explicit zh-CN is a passing semantic control.
const defaults: Languages = {val: "en-US", eastAsia: "zh-CN", bidi: "hi-IN"};
function inspect(output: Uint8Array, format: string) {
  const parts = readZipArchiveEntries(output);
  const xml = (name: string) => parseXml(decode(parts.get(name)), {retainContent: true});
  const tokens = (text: string, languages: Languages) => [...text].map(text => ({text, ...languages}));
  if (format === "docx") {
    const base = {...defaults};
    if (parts.has("word/styles.xml")) for (const node of elements(xml("word/styles.xml"))) {
      if (node.name === "w:docDefaults") for (const lang of elements(node)) if (lang.name === "w:lang")
        for (const key of ["val", "eastAsia", "bidi"] as const) base[key] = attr(lang, `w:${key}`) ?? base[key];
    }
    return [...elements(xml("word/document.xml"))].filter(n => n.name === "w:r").flatMap(run => {
      const languages = {...base}, lang = run.children.find(n => n.name === "w:rPr")?.children.find(n => n.name === "w:lang");
      if (lang) for (const key of ["val", "eastAsia", "bidi"] as const) languages[key] = attr(lang, `w:${key}`) ?? languages[key];
      return tokens([...elements(run)].filter(n => n.name === "w:t").map(n => n.text).join(""), languages);
    });
  }
  const root = xml("content.xml"), nodes = [...elements(root), ...(parts.has("styles.xml") ? elements(xml("styles.xml")) : [])];
  const styles = new Map(nodes.filter(n => n.name === "style:style").map(n => [attr(n, "style:name"), n]));
  function properties(style: XmlElement | undefined, inherited: Languages): Languages {
    if (!style) return inherited;
    const parent = styles.get(attr(style, "style:parent-style-name"));
    const languages = {...(parent ? properties(parent, inherited) : inherited)};
    const props = style.children.find(n => n.name === "style:text-properties");
    if (props) for (const [key, prefix, suffix] of [["val", "fo:", ""], ["eastAsia", "style:", "-asian"], ["bidi", "style:", "-complex"]] as const) {
      const [language, country] = languages[key].split("-");
      languages[key] = `${attr(props, `${prefix}language${suffix}`) ?? language}-${attr(props, `${prefix}country${suffix}`) ?? country}`;
    }
    return languages;
  }
  const base = properties(nodes.find(n => n.name === "style:default-style" && attr(n, "style:family") === "paragraph"), defaults);
  function read(node: XmlElement, inherited: Languages): ReturnType<typeof tokens> {
    const languages = properties(styles.get(attr(node, "text:style-name")), inherited);
    if (node.name === "text:s") return tokens(" ".repeat(Number(attr(node, "text:c") ?? 1)), languages);
    return node.content.flatMap(c => c.kind === "element" ? read(c, languages) : c.kind === "text" ? tokens(c.text, languages) : []);
  }
  return [...elements(root)].filter(n => n.name === "text:p").flatMap(n => read(n, base));
}
function check(output: Uint8Array, format: string, sample: typeof recorded.cases[number]) {
  assert.deepEqual(inspect(output, format), sample.paragraphs.flatMap(p => p.flatMap(([value, val, eastAsia, bidi]) => [...value!].map(text => ({text, val, eastAsia, bidi})))));
}
for (const sample of [...recorded.cases, ...cssRecorded.cases]) for (const format of ["docx", "odt"])
it(`imports recorded HTML language ${sample.name} as ${format}`, async () => {
  const input = encode(sample.html), original = input.slice(), files = new Map([["/input.html", input]]);
  const result = await runSofficeCli(["--convert-to", format, "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  check(files.get(`/input.${format}`)!, format, sample);
  assert.deepEqual(input, original);
});

const mixed = recorded.cases.find(c => c.name === "mixed")!;
const sample = {...mixed, html: mixed.html.replaceAll('lang="', 'style="so-language:')};
for (const format of ["docx", "odt"]) for (const route of ["file", "command"])
it(`preserves HTML language through ${format} ${route}`, async () => {
  const input = encode(sample.html), fs = createMemoryFuseFileSystem(), args = ["--headless", "--convert-to", format, "/input.html"];
  const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
  try {
    await writeFuseFile(fs, "/input.html", input);
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    check(await readFuseFile(fs, `/input.${format}`), format, sample);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => decode(e.name)).sort(), [`input.${format}`, "input.html"].sort());
  } finally {await fs.destroy();}
});
it("keeps synchronous DOCX language semantics and synchronous ODT rejection atomic", () => {
  const input = encode(sample.html), saved = encode("previous ODT"), files = new Map([["/input.html", input], ["/input.odt", saved]]);
  const result = runSofficeCliSync(["--convert-to", "docx", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  check(files.get("/input.docx")!, "docx", sample);
  assert.equal(runSofficeCliSync(["--convert-to", "odt", "/input.html"], files).exitCode, 1);
  assert.deepEqual(files.get("/input.odt"), saved);
  assert.deepEqual(files.get("/input.html"), input);
});
for (const format of ["docx", "odt"]) for (const failure of ["output limit", "cancel"])
it(`keeps HTML ${format} language conversion atomic on ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel language conversion"), handles = new Set<unknown>();
  const input = encode(sample.html), previous = encode("previous output");
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {handles.delete(args[1]); return backing.release(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.html", input); await writeFuseFile(backing, `/input.${format}`, previous);
    await assert.rejects(async () => createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", format, "/input.html"]),
      signal: controller.signal, stdin: toByteSource(""), stderr: {async write() {}}, stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}
    }), failure === "output limit" ? {message: "Output byte limit exceeded"} : reason);
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/input.html"), input);
    assert.deepEqual(await readFuseFile(backing, `/input.${format}`), previous);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(e => decode(e.name)).sort(), [`input.${format}`, "input.html"].sort());
  } finally {await backing.destroy();}
});

for (const format of ["docx", "odt"]) it(`preserves package parts, paragraph structure, text and formatting in ${format}`, async () => {
  const html = '<body><p style="text-align:right;so-language:fr-FR">Before <b>bold <i>italic &amp; &lt;escaped&gt;</i></b> <span style="so-language:en-US">reset</span>.</p><div><p style="so-language:de-DE">After.</p></div></body>';
  const convert = async (html: string) => {
    const files = new Map([["/input.html", encode(html)]]);
    const result = await runSofficeCli(["--convert-to", format, "/input.html"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    return files.get(`/input.${format}`)!;
  };
  const control = await convert(html.replaceAll('so-language:fr-FR', "").replaceAll('so-language:en-US', "").replaceAll('so-language:de-DE', "")), output = await convert(html);
  const plain = readZipArchiveEntries(control), localized = readZipArchiveEntries(output);
  assert.deepEqual([...localized.keys()], [...plain.keys()]);
  const main = format === "docx" ? "word/document.xml" : "content.xml";
  for (const [name, bytes] of plain) if (name !== main) assert.deepEqual(localized.get(name), bytes, name);
  const nodes = (parts: Map<string, Uint8Array>) => [...elements(parseXml(decode(parts.get(main)), {retainContent: true}))];
  for (const name of format === "docx" ? ["w:p", "w:pPr", "w:sectPr", "w:jc"] : ["text:p", "text:section", "text:a"]) {
    const properties = (parts: Map<string, Uint8Array>) => nodes(parts).filter(n => n.name === name).map(n => n.attributes);
    assert.deepEqual(properties(localized), properties(plain));
  }
  if (format === "docx") {
    const properties = (parts: Map<string, Uint8Array>) => nodes(parts).filter(n => n.name === "w:r").flatMap(run => {
      const properties = run.children.find(n => n.name === "w:rPr")?.children.filter(n => n.name !== "w:lang").map(n => [n.name, n.attributes]) ?? [];
      return run.children.filter(n => n.name === "w:t").flatMap(n => [...n.text].map(text => ({text, properties})));
    });
    assert.deepEqual(properties(localized), properties(plain));
  } else {
    const properties = (parts: Map<string, Uint8Array>) => nodes(parts).filter(n => n.name === "style:style" && !attr(n, "style:name")?.startsWith("HtmlLanguage"));
    assert.deepEqual(properties(localized), properties(plain));
  }
  assert.deepEqual(inspect(output, format).map(c => c.text), inspect(control, format).map(c => c.text));
});

for (const format of ["docx", "odt"]) it(`keeps linked notes separate from body language in ${format}`, async () => {
  const html = '<p lang="fr-FR">Before<a class="sdfootnoteanc" name="sdfootnote1anc" href="#sdfootnote1sym">1</a>after</p>' +
    '<div id="sdfootnote1"><p><a class="sdfootnotesym" name="sdfootnote1sym" href="#sdfootnote1anc">1</a>Note</p></div>';
  const files = new Map([["/input.html", encode(html)]]), result = await runSofficeCli(["--convert-to", format, "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const tokens = inspect(files.get(`/input.${format}`)!, format);
  assert.deepEqual(tokens.filter(c => c.val === "fr-FR").map(c => c.text).join(""), "Beforeafter");
});
