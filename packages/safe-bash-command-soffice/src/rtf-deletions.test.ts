import {PagedStorage} from "@poe-code/safe-fs/storage";
import {RetainedRtfText} from "./retained-rtf.js";
import {PdfDocument} from "@poe-code/pdf-ast";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./rtf-deletions-cases.json" with {type: "json"};

// Recorded LibreOffice WASM 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// deleted0 retains deletions; author colors depend on session.
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function content(node: XmlElement): string {return node.content.map(c => c.kind === "text" ? c.text : c.kind === "element" ? content(c) : "").join("");}
function revisions(bytes: Uint8Array, format: string) {
  const parts = readZipArchiveEntries(bytes), root = parseXml(decode(parts.get(format === "docx" ? "word/document.xml" : "content.xml")), {retainContent: true});
  const nodes = [...elements(root)], result: {kind: string; text: string; start: number; end: number; author: string; date: string}[] = [];
  let text = "";
  const regions = new Map(nodes.filter(n => n.name === "text:changed-region").map(n => [attr(n, "text:id"), n]));
  const active = new Map<string, typeof result[number]>();
  function walk(node: XmlElement) {
    if (node.name === "text:tracked-changes" || node.name === "w:pPr" || node.name === "w:rPr") return;
    if (node.name === "w:ins" || node.name === "w:del") {
      const start = text.length;
      for (const child of node.children) walk(child);
      result.push({kind: node.name === "w:del" ? "deletion" : "insertion", text: text.slice(start), start, end: text.length, author: attr(node, "w:author") ?? "", date: (attr(node, "w:date") ?? "").replace(/Z$/, "")});
      return;
    }
    if (node.name === "text:change") {
      const region = regions.get(attr(node, "text:change-id"))!, info = [...elements(region)];
      const start = text.length;
      for (const child of region.children[0]!.children) if (child.name !== "office:change-info") walk(child);
      result.push({kind: "deletion", text: text.slice(start), start, end: text.length, author: content(info.find(n => n.name === "dc:creator")!), date: content(info.find(n => n.name === "dc:date")!).replace(/Z$/, "")});
      return;
    }
    if (node.name === "text:change-start") {
      const id = attr(node, "text:change-id")!, region = regions.get(id)!;
      const info = [...elements(region)];
      const record = {kind: "insertion", text: "", start: text.length, end: text.length, author: content(info.find(n => n.name === "dc:creator")!), date: content(info.find(n => n.name === "dc:date")!).replace(/Z$/, "")};
      active.set(id, record); result.push(record); return;
    }
    if (node.name === "text:change-end") {const record = active.get(attr(node, "text:change-id")!)!; record.end = text.length; record.text = text.slice(record.start); return;}
    if (node.name === "w:t" || node.name === "w:delText") {text += content(node); return;}
    if (node.name === "text:s") {text += " ".repeat(Number(attr(node, "text:c") ?? 1)); return;}
    for (const child of node.content) {
      if (child.kind === "element") walk(child);
      else if (format === "odt" && child.kind === "text") text += child.text;
    }
  }
  walk(nodes.find(n => n.name === (format === "docx" ? "w:body" : "office:text"))!);
  return {revisions: result, text};
}

for (const sample of cases) for (const route of sample.format === "docx" ? ["sync", "file"] as const : ["file"] as const)
it(`preserves recorded deletion anchors: ${sample.name} (${route})`, async () => {
  const input = encode(sample.rtf), original = input.slice(), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  try {
    assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--convert-to", sample.format, "/input.rtf"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
    assert.equal(result.exitCode, 0);
    const output = route === "sync" ? files.get(`/input.${sample.format}`)! : await readFuseFile(fs, `/input.${sample.format}`);
    assert.deepEqual(revisions(output, sample.format), {revisions: sample.revisions, text: sample.pdfText});
    assert.deepEqual(input, original); assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
  } finally {await fs.destroy();}
});

for (const route of ["async", "command"] as const) it(`exposes separate authors through ${route}`, async () => {
  const sample = cases.find(c => c.name === "docx-replacement")!, input = encode(sample.rtf), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--convert-to", "docx", "/input.rtf"];
    const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(revisions(route === "async" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx"), "docx"), {revisions: sample.revisions, text: sample.pdfText});
  } finally {await fs.destroy();}
});

for (const sample of cases) for (const route of ["sync", "file"] as const)
it(`displays recorded deletion anchors: ${sample.name} (${route})`, async () => {
  const input = encode(sample.rtf), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--convert-to", "pdf", "/input.rtf"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
    assert.equal(result.exitCode, 0);
    const pdf = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const {glyphs, paths} = pdf.getPage(0).evaluateDisplayList();
    assert.equal(glyphs.map(g => g.unicode).join(""), sample.pdfText);
    const bars = paths.filter(path => {const [a, b] = path.segments; return a?.kind === "move" && b?.kind === "line" && a.x === b.x;});
    const lines = paths.filter(path => {const [a, b] = path.segments; return a?.kind === "move" && b?.kind === "line" && a.y === b.y;});
    assert.equal(bars.length, sample.revisions.length ? 1 : 0);
    if (bars.length) {
      const first = bars[0]!.segments[0]!;
      assert.ok(first.kind === "move");
      assert.ok(Math.abs(first.x - (sample.format === "docx" ? 64.95 : 49.65)) < 0.05);
    }
    for (const [offset, glyph] of glyphs.entries()) {
      if (glyph.unicode === " ") continue;
      const changed = sample.revisions.find(r => offset >= r.start && offset < r.end);
      const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
      const covered = lines.some(path => {
        const [a, b] = path.segments;
        return a?.kind === "move" && b?.kind === "line" && a.x < middle && b.x > middle && (changed?.kind === "deletion" ? a.y > glyph.baselineY && a.y - glyph.baselineY < 5 : a.y < glyph.baselineY && glyph.baselineY - a.y < 4);
      });
      assert.equal(covered, !!changed, `${offset}: ${glyph.unicode}`);
    }
  } finally {await fs.destroy();}
});

for (const format of ["docx", "odt", "pdf"]) for (const mode of ["output limit", "cancel", ...(format === "odt" ? [] : ["publish"])])
it(`keeps deletion output atomic and closes scratch storage: ${format} ${mode}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), scratch = new Set<unknown>();
  const input = encode(cases.find(c => c.name === "docx-replacement")!.rtf), saved = encode("previous output");
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const handle = await backing.createAnonymous!(...args); scratch.add(handle.fh); return handle;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 65536); if (mode === "cancel") controller.abort(failure); return backing.read(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "publish") throw failure; return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.rtf", input); await writeFuseFile(backing, `/input.${format}`, saved);
    await assert.rejects(runSofficeFileCli(["--convert-to", format, "/input.rtf"], {filesystem: fs, signal: controller.signal, ...sinks,
      limits: mode === "output limit" ? {maxOutputBytes: 1} : {}}), error => mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(backing, `/input.${format}`), saved);
    assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input); assert.equal(scratch.size, 0);
  } finally {await backing.destroy();}
});

for (const sample of cases) it(`keeps displayed deletion text in TXT: ${sample.name}`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", encode(sample.rtf));
    const result = await runSofficeFileCli(["--convert-to", "txt", "/input.rtf"], {filesystem: fs, ...sinks});
    assert.equal(result.exitCode, 0);
    assert.equal(decode(await readFuseFile(fs, "/input.txt")).replaceAll("\r", "").replaceAll("\n", ""), sample.pdfText);
  } finally {await fs.destroy();}
});

for (const format of ["docx", "odt"] as const) it(`preserves adjacent deletion authors and nested styles in ${format}`, async () => {
  const input = encode(String.raw`{\rtf1{\*\revtbl{Ada;}{Ben;}}Before {\deleted\revauthdel0\revdttmdel130363848 old{\b bold}{\plain plain}}{\deleted0\revauthdel1\revdttmdel131683020 next}{\revised\revauth0\revdttm130363848 new} after\par}`);
  const files = new Map([["/input.rtf", input]]), result = await runSofficeCli(["--convert-to", format, "/input.rtf"], files);
  assert.equal(result.exitCode, 0);
  const output = files.get(`/input.${format}`)!, actual = revisions(output, format);
  assert.equal(actual.text, "Before oldboldplainnextnew after");
  assert.deepEqual(actual.revisions.map(r => [r.kind, r.author, r.text, r.start, r.end]), [
    ["deletion", "Ada", "oldboldplain", 7, 19], ["deletion", "Ben", "next", 19, 23], ["insertion", "Ada", "new", 23, 26]
  ]);
  const parts = readZipArchiveEntries(output), root = parseXml(decode(parts.get(format === "docx" ? "word/document.xml" : "content.xml")), {retainContent: true});
  const nodes = [...elements(root)];
  if (format === "docx") {
    const deleted = nodes.filter(n => n.name === "w:del");
    assert.equal(deleted.length, 2);
    assert.ok([...elements(deleted[0]!)].some(n => n.name === "w:b"));
    assert.equal([...elements(deleted[0]!)].filter(n => n.name === "w:t").length, 0);
  } else {
    const deleted = nodes.filter(n => n.name === "text:deletion");
    assert.equal(deleted.length, 2);
    const bold = [...elements(deleted[0]!)].filter(n => n.name === "text:span").filter(span => {
      const style = nodes.find(n => n.name === "style:style" && attr(n, "style:name") === attr(span, "text:style-name"));
      return style && [...elements(style)].some(n => attr(n, "fo:font-weight") === "bold");
    });
    assert.deepEqual(bold.map(content), ["bold"]);
    assert.equal(nodes.filter(n => n.name === "text:change").length, 2);
  }
});

it("retains long Unicode authors and scoped deletions with a one-page cache across inputs", async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal, storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  try {
    const author = "Ada & \u2603 ".repeat(180), encodedAuthor = String.raw`Ada & \u9731? `.repeat(180);
    const input = encode(String.raw`{\rtf1{\*\revtbl{${encodedAuthor};}}Before {\deleted\revauthdel0\revdttmdel130363848 new{\b bold}{\plain plain}${"{".repeat(260)} nested${"}".repeat(260)}} after{\*\unknown\deleted ignored}\par}`);
    const document = new RetainedRtfText(storage, signal), position = await storage.append(input);
    const snapshot = await document.retain(position, input.length, false, false, true);
    const runs = [];
    for await (const run of document.styles(snapshot, 0)) runs.push(run);
    const changed = runs.filter(run => run.trackedChange), plain = runs.filter(run => !run.trackedChange);
    assert.ok(changed.length >= 3); assert.equal(plain.length, 2);
    assert.equal(new Set(changed.map(run => run.trackedChange!.id)).size, 1);
    for (const run of changed) {
      const insertion = run.trackedChange!;
      assert.equal(insertion.kind, "deletion");
      assert.equal(decode(await storage.read(insertion.author.position, insertion.author.size)), author);
      assert.equal(insertion.date, "2024-05-06T07:08:00Z");
    }
    const nextInput = encode(String.raw`{\rtf1 Plain\par}`), next = await document.retain(await storage.append(nextInput), nextInput.length, false, false, true);
    for await (const run of document.styles(next, 0)) assert.equal(run.trackedChange, undefined);
    for await (const run of document.styles(snapshot, 0)) if (run.trackedChange) assert.equal(decode(await storage.read(run.trackedChange.author.position, run.trackedChange.author.size)), author);
    assert.deepEqual(new Uint8Array(await storage.read(position, input.length)), input);
  } finally {await storage.close(); await fs.destroy();}
});
