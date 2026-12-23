import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output);
  const styles = [...elements(parseXml(decode(parts.get("styles.xml")), {retainContent: true}))];
  const content = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  const runs = (nodes: XmlElement[]) => nodes.filter(node => node.localName === "span" && !node.children.some(child => child.localName === "span") && text(node)).map(span => {
    const style = [...styles, ...content].find(node => node.localName === "style" && attr(node, "name") === attr(span, "style-name"));
    assert.ok(style);
    const properties = style.children.find(node => node.localName === "text-properties");
    assert.ok(properties);
    return {text: text(span), underline: attr(properties, "text-underline-style"), type: attr(properties, "text-underline-type"), mode: attr(properties, "text-underline-mode"), underlineColor: attr(properties, "text-underline-color"), strike: attr(properties, "text-line-through-style"), strikeType: attr(properties, "text-line-through-type"), strikeWidth: attr(properties, "text-line-through-width"), italic: attr(properties, "font-style"), bold: attr(properties, "font-weight"), color: attr(properties, "color")};
  });
  return {styles, content, runs};
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM reread of these inputs:
// Both stories retain single/double, word-only, dotted, dashed and wave underlines, or strikethroughs.
for (const [fixture, decoration, type, mode, pattern = "solid"] of [["underline", "underline", "single"], ["underline-double", "underline", "double"], ["underline-words", "underline", "single", "skip-white-space"], ["underline-dotted", "underline", "single", undefined, "dotted"], ["underline-dash", "underline", "single", undefined, "dash"], ["underline-wave", "underline", "single", undefined, "wave"], ["strike", "strike", "single"]] as const)
for (const kind of ["header", "footer"] as const) it(`preserves supplied ${fixture} ${kind} in ODT`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-story-${fixture}/${kind}.docx`, import.meta.url)));
  const original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  const {styles, content, runs} = inspect(files.get("/source.odt")!);
  const story = styles.find(node => node.localName === kind)!;
  assert.deepEqual(runs([...elements(story)]).map(run => [run.text, run[decoration]]), [[type === "double" || mode || pattern !== "solid" ? "Alpha Beta Gamma" : "Story Ab12", pattern]]);
  assert.deepEqual(runs([...elements(story)]).map(run => decoration === "underline" ? run.type : run.strikeType), [type]);
  assert.deepEqual(runs([...elements(story)]).map(run => run.mode), [mode]);
  assert.equal(content.filter(node => node.localName === "p").map(text).join(""), "BODY marker");
});

// Recorded WASM exports retain these underline colors independently of #124a80 text.
for (const kind of ["header", "footer"] as const)
for (const [color, rgb] of [["red", "#cc2211"], ["blue", "#1133cc"]] as const)
it(`preserves supplied ${color} underline RGB in the ${kind}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-story-underline-color/${kind}-${color}.docx`, import.meta.url)));
  const original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  const {styles, content, runs} = inspect(files.get("/source.odt")!);
  const story = styles.find(node => node.localName === kind)!;
  assert.deepEqual(runs([...elements(story)]).map(run => [run.text, run.underline, run.type, run.underlineColor, run.color]),
    [["Alpha Beta Gamma", "solid", "single", rgb, "#124a80"]]);
  assert.equal(content.filter(node => node.localName === "p").map(text).join(""), "BODY marker");
});

const cases = [
  ["Plain", "", "none", "none"], ["Underlined", '<w:u w:val="single"/>', "solid", "none"],
  ["Double", '<w:u w:val="double"/>', "solid", "none", "double"],
  ["Double strike", '<w:u w:val="double"/><w:strike/>', "solid", "solid", "double"],
  ["Alpha  Beta Gamma", '<w:u w:val="words"/>', "solid", "none", "single", "skip-white-space"],
  ["Off after words", '<w:u w:val="none"/>', "none", "none"],
  ["Words strike", '<w:u w:val="words"/><w:strike/>', "solid", "solid", "single", "skip-white-space"],
  ["Dotted", '<w:u w:val="dotted"/>', "dotted", "none"],
  ["Off after dotted", '<w:u w:val="none"/>', "none", "none"],
  ["Red dotted strike", '<w:u w:val="dotted" w:color="CC2211"/><w:strike/>', "dotted", "solid", "single", undefined, "#cc2211"],
  ["Dashed", '<w:u w:val="dash"/>', "dash", "none"],
  ["Off after dash", '<w:u w:val="none"/>', "none", "none"],
  ["Red dashed strike", '<w:u w:val="dash" w:color="CC2211"/><w:strike/>', "dash", "solid", "single", undefined, "#cc2211"],
  ["Wave", '<w:u w:val="wave"/>', "wave", "none"],
  ["Off after wave", '<w:u w:val="none"/>', "none", "none"],
  ["Red wave strike", '<w:u w:val="wave" w:color="CC2211"/><w:strike/>', "wave", "solid", "single", undefined, "#cc2211"],
  ["Single", '<w:u w:val="single"/>', "solid", "none"],
  ["Red", '<w:u w:val="single" w:color="CC2211"/>', "solid", "none", "single", undefined, "#cc2211"],
  ["Blue", '<w:u w:val="single" w:color="1133CC"/>', "solid", "none", "single", undefined, "#1133cc"],
  ["Off color", '<w:u w:val="none" w:color="CC2211"/>', "none", "none"],
  ["Red words", '<w:u w:val="words" w:color="CC2211"/>', "solid", "none", "single", "skip-white-space", "#cc2211"],
  ["Blue double strike", '<w:u w:val="double" w:color="1133CC"/><w:strike/>', "solid", "solid", "double", undefined, "#1133cc"],
  ["Auto", '<w:u w:val="single" w:color="auto"/>', "solid", "none"],
  ...["none", "0", "false", "off"].map(value => [value, `<w:u w:val="${value}"/>`, "none", "none"] as const),
  ["Strike", "<w:strike/>", "none", "solid"],
  ...["1", "true", "on"].map(value => [value, `<w:strike w:val="${value}"/>`, "none", "solid"] as const),
  ...["0", "false", "off"].map(value => [value, `<w:strike w:val="${value}"/>`, "none", "none"] as const),
  ["Inherited", '<w:rStyle w:val="Strike"/>', "none", "solid"],
  ["Reset", '<w:rStyle w:val="Strike"/><w:strike w:val="0"/>', "none", "none"],
  ["DoubleStrike", "<w:dstrike/>", "none", "solid", undefined, undefined, undefined, "double"],
  ...["0", "false", "off"].flatMap(value => [
    [value, `<w:dstrike w:val="${value}"/>`, "none", "none"],
    ["DoubleAgain", "<w:dstrike/>", "none", "solid", undefined, undefined, undefined, "double"]
  ] as const),
  ["SingleAfterDouble", "<w:strike/>", "none", "solid"],
  ["InheritedDouble", '<w:rStyle w:val="DoubleStrike"/>', "none", "solid", undefined, undefined, undefined, "double"],
  ["ResetDouble", '<w:rStyle w:val="DoubleStrike"/><w:dstrike w:val="0"/>', "none", "none"],
  ["OverrideDouble", '<w:rStyle w:val="DoubleStrike"/><w:strike/>', "none", "solid"],
  ["WaveDoubleStrike", '<w:u w:val="wave" w:color="CC2211"/><w:dstrike/>', "wave", "solid", "single", undefined, "#cc2211", "double"],
  ["Both", '<w:u w:val="single"/><w:strike/>', "solid", "solid"],
  ["After", "", "none", "none"]
] as const;
function mixedInput() {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const paragraph = `<w:p>${cases.map(([text, properties]) => `<w:r><w:rPr><w:b/><w:i/><w:color w:val="123456"/>${properties}</w:rPr><w:t>${text}</w:t></w:r>`).join("")}</w:p>`;
  const fields = '<w:p><w:fldSimple w:instr="PAGE"><w:r><w:t>99</w:t></w:r></w:fldSimple><w:fldSimple w:instr="NUMPAGES"><w:r><w:t>99</w:t></w:r></w:fldSimple></w:p>';
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><w:rPr><w:u w:val="single"/><w:b/><w:color w:val="654321"/></w:rPr><w:t>Body</w:t></w:r></w:p><w:sectPr><w:headerReference w:type="default" r:id="header"/><w:footerReference w:type="default" r:id="footer"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}><w:style w:type="character" w:styleId="Strike"><w:rPr><w:strike/></w:rPr></w:style><w:style w:type="character" w:styleId="DoubleStrike"><w:rPr><w:dstrike/></w:rPr></w:style></w:styles>`),
    "word/_rels/document.xml.rels": encode(`<Relationships>${["header", "footer"].map(kind => `<Relationship Id="${kind}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="${kind}.xml"/>`).join("")}</Relationships>`),
    "word/header.xml": encode(`<w:hdr ${ns}>${paragraph}${fields}</w:hdr>`),
    "word/footer.xml": encode(`<w:ftr ${ns}>${paragraph}${fields}</w:ftr>`)
  });
}

for (const route of ["async", "file", "command"] as const) it(`preserves mixed header/footer decorations and fields through ${route}`, async () => {
  const input = mixedInput(), original = input.slice(), fs = createMemoryFuseFileSystem();
  let chunks = 0;
  const filesystem = new Proxy(fs, {get(target, key) {
    if (key === "publish") return async (parent: Parameters<NonNullable<typeof fs.publish>>[0], name: Uint8Array, source: AsyncIterable<Uint8Array>, options: Parameters<NonNullable<typeof fs.publish>>[3]) =>
      target.publish!(parent, name, (async function* () {for await (const bytes of source) {chunks++; assert.ok(bytes.length <= 16384); yield bytes;}})(), options);
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  }});
  try {
    const args = ["--headless", "--convert-to", "odt:writer8", "/source.docx"];
    let output: Uint8Array;
    if (route === "async") {
      const files = new Map([["/source.docx", input]]);
      const result = await runSofficeCli(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      output = files.get("/source.odt")!;
    } else {
      await writeFuseFile(fs, "/source.docx", input); await writeFuseFile(fs, "/source.odt", encode("previous"));
      const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}};
      const result = route === "file" ? await runSofficeFileCli(args, {filesystem, stdout, stderr}) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs: filesystem, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr
      });
      assert.equal(result.exitCode, 0);
      assert.ok(chunks);
      assert.deepEqual(await readFuseFile(fs, "/source.docx"), original);
      output = await readFuseFile(fs, "/source.odt");
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
    }
    assert.deepEqual(input, original);
    const {styles, content, runs} = inspect(output);
    for (const kind of ["header", "footer"]) {
      const story = [...elements(styles.find(node => node.localName === kind)!)];
      const paragraphs = story.filter(node => node.localName === "p" && text(node));
      assert.deepEqual(runs([...elements(paragraphs[0]!)]).flatMap(run => Array.from(run.text, character => ({...run, text: character}))),
        cases.flatMap(([text, , underline, strike, type = "single", mode, underlineColor = "font-color", strikeType = "single"]) => Array.from(text, character => ({text: character, underline, type: underline !== "none" ? type : undefined, mode, underlineColor: underline !== "none" ? underlineColor : undefined, strike, strikeType: strike === "solid" ? strikeType : undefined, strikeWidth: strike === "solid" ? "auto" : undefined, italic: "italic", bold: "bold", color: "#123456"}))));
      assert.deepEqual(paragraphs.map(text), [cases.map(([text]) => text).join(""), "11"]);
      assert.equal(story.filter(node => node.localName === "page-number").length, 1);
      assert.equal(story.filter(node => node.localName === "page-count").length, 1);
    }
    assert.deepEqual(runs(content), [{text: "Body", underline: "solid", type: "single", mode: undefined, underlineColor: undefined, strike: "none", strikeType: "none", strikeWidth: undefined, italic: "normal", bold: "bold", color: "#654321"}]);
  } finally {await fs.destroy();}
});

for (const route of ["file", "command"] as const)
for (const mode of ["input limit", "output limit", "storage failure", "cancel conversion", "cancel publication"] as const)
it(`keeps decorated story source and output sentinel on ${mode} (${route})`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = mixedInput(), saved = encode("previous"), scratch = new Set<unknown>();
  let created = 0, closed = 0;
  const createAnonymous = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs), publish = fs.publish!.bind(fs);
  try {
    await writeFuseFile(fs, "/source.docx", input); await writeFuseFile(fs, "/source.odt", saved);
    fs.createAnonymous = async (...args) => {const entry = await createAnonymous(...args); scratch.add(entry.fh); created++; return entry;};
    fs.release = async (...args) => {if (scratch.delete(args[1])) closed++; return release(...args);};
    if (mode === "storage failure" || mode === "cancel conversion") {
      const write = PagedStorage.prototype.write; let writes = 0;
      t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
        assert.ok(bytes.length <= 16384);
        if (++writes === 8) {
          if (mode === "storage failure") throw failure;
          controller.abort(failure);
        }
        return write.call(this, position, bytes);
      });
    }
    fs.publish = async (parent, name, chunks, options) => publish(parent, name, (async function* () {
      for await (const bytes of chunks) {
        assert.ok(bytes.length <= 16384);
        if (mode === "cancel publication") controller.abort(failure);
        yield bytes;
      }
    })(), options);
    const limits = mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {};
    const args = ["--convert-to", "odt", "/source.docx"], io = {stdout: {async write() {}}, stderr: {async write() {}}};
    const operation = async () => route === "file" ? runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits, ...io})
      : createSofficeCommand({limits}).execute({fs, signal: controller.signal, command: "soffice", cwd: "/", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    if (mode === "storage failure") assert.equal((await operation()).exitCode, 1);
    else await assert.rejects(operation, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
    assert.equal(closed, created);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/source.odt"), saved);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await fs.destroy();}
});
