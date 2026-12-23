import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {RetainedRtfText} from "./retained-rtf.js";
import recorded from "./fixtures/rtf-caps.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function characters(bytes: Uint8Array, format: "docx" | "odt") {
  const root = parseXml(decode(readZipArchiveEntries(bytes).get(format === "docx" ? "word/document.xml" : "content.xml")!), {retainContent: true});
  const nodes = [...elements(root)];
  if (format === "docx") return nodes.filter(n => n.name === "w:r").flatMap(run => {
    const caps = run.children.find(n => n.name === "w:rPr")?.children.find(n => n.name === "w:caps");
    return run.children.filter(n => n.name === "w:t").flatMap(n => [...n.text].map(text => ({text, caps: caps ? !["0", "false", "off"].includes(attr(caps, "w:val") ?? "true") : null})));
  });
  const styles = new Map(nodes.filter(n => n.name === "style:style").map(n => [attr(n, "style:name"), n]));
  const read = (node: XmlElement, caps: boolean | null = null): {text: string; caps: boolean | null}[] => {
    const property = attr(styles.get(attr(node, "text:style-name"))?.children.find(n => n.name === "style:text-properties"), "fo:text-transform");
    if (property !== undefined) caps = property === "uppercase";
    if (node.name === "text:s") return Array.from({length: Number(attr(node, "text:c") ?? 1)}, () => ({text: " ", caps}));
    return node.content.flatMap(child => child.kind === "element" ? read(child, caps) : child.kind === "text" ? [...child.text].map(text => ({text, caps})) : []);
  };
  return nodes.filter(n => n.name === "text:p").flatMap(n => read(n));
}
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
async function convert(input: Uint8Array, format: string, route: "sync" | "async" | "file" | "command") {
  const files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--headless", "--convert-to", format, "/input.rtf"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, JSON.stringify(result));
    assert.deepEqual(files.get("/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.ok(!(await readFuseDirectory(fs, "/")).some(entry => decode(entry.name).startsWith(".poe-")));
    return route === "sync" || route === "async" ? files.get(`/input.${format}`)! : await readFuseFile(fs, `/input.${format}`);
  } finally {await fs.destroy();}
}

// Compact recorded WASM exports; no reference executable is needed at test time.
for (const route of ["sync", "file"] as const) for (const sample of recorded.cases)
for (const format of ["docx", "odt", "pdf", "txt"] as const)
it(`preserves recorded scoped RTF caps: ${sample.name} → ${format} (${route})`, async () => {
  const reference = sample.formats[format], input = encode(reference.rtf);
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const output = await convert(input, format, format === "odt" && route === "sync" ? "async" : route);
  if (format === "docx" || format === "odt") {
    assert.deepEqual(characters(output, format), sample.formats[format].runs.flatMap(run => [...run.text].map(text => ({text, caps: run.caps}))));
  } else if (format === "txt") assert.equal(decode(output).trimEnd(), sample.formats.txt.text.trimEnd());
  else {
    const document = PdfDocument.load(output);
    assert.equal(document.pageCount, 1);
    const glyphs = document.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), sample.formats.pdf.text.replaceAll("\n", ""));
    assert.ok(glyphs.every(g => Math.abs(g.fontSize - sample.formats.pdf.fontSize) < 0.001), "all caps retain the recorded full font size");
    glyphs.forEach((glyph, index) => assert.ok(Math.abs(glyph.matrix[4] - sample.formats.pdf.glyphX[index]!) < 0.025, `recorded glyph origin ${index}`));
  }
});
for (const route of ["async", "command"] as const) it(`exposes scoped caps through ${route}`, async () => {
  const sample = recorded.cases.find(c => c.name === "caps-nested-off")!.formats.docx;
  assert.deepEqual(characters(await convert(encode(sample.rtf), "docx", route), "docx"), sample.runs.flatMap(run => [...run.text].map(text => ({text, caps: run.caps}))));
});
it("retains caps across the bounded group cache", async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  const input = encode(String.raw`{\rtf1 {\caps MiXeD${"{".repeat(260)}\caps0 KeepCase${"}".repeat(260)} words} after.}`);
  try {
    const position = await storage.append(input), text = new RetainedRtfText(storage, signal);
    const snapshot = await text.retain(position, input.length);
    const styles = [];
    for await (const style of text.styles(snapshot, 0)) styles.push(style.caps ?? null);
    assert.deepEqual(styles, [true, false, true, null]);
    assert.deepEqual(new Uint8Array(await storage.read(position, input.length)), input);
  } finally {await storage.close(); await fs.destroy();}
});
for (const route of ["sync", "file"] as const) it(`keeps authored Unicode editable across text buffers (${route})`, async () => {
  const input = encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Times New Roman;}}${"a".repeat(4095)}{\caps \u223?\u233?\u-10179?\u-8704?}Z}`);
  const actual = characters(await convert(input, "docx", route), "docx");
  assert.equal(actual.map(c => c.text).join(""), "a".repeat(4095) + "ßé😀Z");
  assert.deepEqual(actual.slice(4095).map(c => c.caps), [true, true, true, null]);
});

for (const mode of ["input limit", "output limit", "cancel", "storage", "publish"] as const)
it(`keeps caps conversion bounded and atomic on ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), scratch = new Set<unknown>();
  t.after(() => fs.destroy());
  const input = encode(recorded.cases.find(c => c.name === "caps")!.formats.docx.rtf), saved = encode("previous DOCX");
  await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.docx", saved);
  const write = PagedStorage.prototype.write;
  let serialized = false;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).includes("<w:caps")) {
      serialized = true;
      if (mode === "cancel") controller.abort(failure);
      if (mode === "storage") throw failure;
    }
    return write.call(this, position, bytes);
  });
  const backing = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);},
    async read(...args: Parameters<typeof fs.read>) {assert.ok(args[3] <= 16384); return fs.read(...args);},
    async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {if (mode === "publish") throw failure; return fs.publish!(...args);}
  };
  let diagnostic = "";
  const operation = runSofficeFileCli(["--convert-to", "docx", "/input.rtf"], {filesystem: backing, ...sinks,
    stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}, signal: controller.signal,
    limits: mode === "input limit" ? {maxInputBytes: input.length - 1} : mode === "output limit" ? {maxOutputBytes: 1} : {}});
  if (mode === "storage") {
    assert.equal((await operation).exitCode, 1);
    assert.ok(diagnostic.includes("storage"));
  } else await assert.rejects(operation, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
  assert.equal(serialized, mode !== "input limit");
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), saved);
  assert.equal(scratch.size, 0);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
});
