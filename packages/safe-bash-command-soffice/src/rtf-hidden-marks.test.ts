import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {RetainedRtfText} from "./retained-rtf.js";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./rtf-hidden-marks-cases.json" with {type: "json"};

// Recorded LibreOffice WASM 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// Paragraph marks are independent of the preceding character's hidden property.
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const attr = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.name === name)?.value;
function text(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function paragraphs(bytes: Uint8Array, format: string) {
  const parts = readZipArchiveEntries(bytes), root = parseXml(decode(parts.get(format === "docx" ? "word/document.xml" : "content.xml")), {retainContent: true});
  const nodes = [...elements(root)], styles = new Map(nodes.filter(n => n.name === "style:style").map(n => [attr(n, "style:name"), n]));
  return nodes.filter(n => n.name === (format === "docx" ? "w:p" : "text:p")).map(node => {
    const marker = format === "docx" ? node.children.find(n => n.name === "w:pPr")?.children.find(n => n.name === "w:rPr")
      : styles.get(attr(node, "loext:marker-style-name")) ?? styles.get(attr(node, "text:style-name"));
    const hidden = format === "docx" ? marker?.children.some(n => n.name === "w:vanish" && attr(n, "w:val") !== "0")
      : attr(marker?.children.find(n => n.name === "style:text-properties"), "text:display") === "none";
    return {text: text(node), hidden: !!hidden};
  });
}

for (const sample of cases) for (const route of sample.format === "docx" ? ["sync", "file"] as const : ["file"] as const)
it(`preserves recorded paragraph marks: ${sample.name} (${route})`, async () => {
  const input = encode(sample.rtf), original = input.slice(), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  await writeFuseFile(fs, "/input.rtf", input);
  const args = ["--convert-to", sample.format, "/input.rtf"];
  const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
  assert.equal(result.exitCode, 0);
  const output = route === "sync" ? files.get(`/input.${sample.format}`)! : await readFuseFile(fs, `/input.${sample.format}`);
  assert.deepEqual(paragraphs(output, sample.format), sample.paragraphs);
  assert.deepEqual(input, original);
  assert.deepEqual(route === "sync" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), original);
});

for (const sample of cases) for (const route of ["sync", "file"] as const)
it(`lays out recorded hidden boundaries: ${sample.name} (${route})`, async () => {
  const fs = createMemoryFuseFileSystem(), input = encode(sample.rtf), files = new Map([["/input.rtf", input]]);
  await writeFuseFile(fs, "/input.rtf", input);
  const args = ["--convert-to", "pdf", "/input.rtf"];
  const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
  assert.equal(result.exitCode, 0);
  const pdf = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs, lines = new Map<number, string>();
  for (const glyph of glyphs) lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
  assert.deepEqual([...lines.values()], sample.pdfLines);
  assert.ok(Math.abs(792 - glyphs[0]!.baselineY - sample.firstBaseline) < 0.05, `first baseline ${792 - glyphs[0]!.baselineY}`);
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
  await fs.destroy();
});

for (const route of ["async", "command"] as const) it(`exposes hidden marks through ${route} and keeps TXT text`, async () => {
  const sample = cases[0]!, input = encode(sample.rtf), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.rtf", input);
  for (const format of ["docx", "txt"]) {
    const args = ["--convert-to", format, "/input.rtf"];
    const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    const output = route === "async" ? files.get(`/input.${format}`)! : await readFuseFile(fs, `/input.${format}`);
    if (format === "docx") assert.deepEqual(paragraphs(output, format), sample.paragraphs);
    else assert.deepEqual(decode(output).trim().split("\n"), sample.paragraphs.map(p => p.text));
  }
});

it("retains independent marks through nested groups, resets and subsequent inputs", async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal, storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  try {
    const input = encode(String.raw`{\rtf1 A{\v\par}B\par\v C{\v0\par}D\par\plain E\par\v\pard F\par\v0 G{\*\unknown\v}\par${"{".repeat(260)}\v H\par${"}".repeat(260)}I\par}`);
    const text = new RetainedRtfText(storage, signal), position = await storage.append(input);
    const snapshot = await text.retain(position, input.length, false, false, true);
    assert.equal(snapshot.count, 9);
    assert.deepEqual(await Promise.all(Array.from({length: snapshot.count}, (_, i) => text.paragraphMarkHidden(snapshot, i))), [true, false, false, true, false, true, false, true, false]);
    const nextInput = encode(String.raw`{\rtf1 Visible\par}`), next = await text.retain(await storage.append(nextInput), nextInput.length, false, false, true);
    assert.equal(await text.paragraphMarkHidden(next, 0), false);
    assert.deepEqual(new Uint8Array(await storage.read(position, input.length)), input);
  } finally {await storage.close(); await fs.destroy();}
});

for (const format of ["docx", "odt", "pdf"]) for (const mode of ["input limit", "output limit", "cancel", ...(format === "odt" ? [] : ["publish"])])
it(`keeps hidden-mark output atomic and cleans storage: ${format} ${mode}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), scratch = new Set<unknown>();
  const input = encode(cases[0]!.rtf), saved = encode("previous output");
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const handle = await backing.createAnonymous!(...args); scratch.add(handle.fh); return handle;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 65536); if (mode === "cancel") controller.abort(failure); return backing.read(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "publish") throw failure; return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.rtf", input); await writeFuseFile(backing, `/input.${format}`, saved);
    await assert.rejects(runSofficeFileCli(["--convert-to", format, "/input.rtf"], {filesystem: fs, signal: controller.signal, ...sinks,
      limits: mode === "input limit" ? {maxInputBytes: input.length - 1} : mode === "output limit" ? {maxOutputBytes: 1} : {}}),
    error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(backing, `/input.${format}`), saved);
    assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(e => decode(e.name)).sort(), [`input.${format}`, "input.rtf"]);
  } finally {await backing.destroy();}
});
