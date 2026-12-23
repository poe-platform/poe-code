import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./fixtures/rtf-left-tabs.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspect(bytes: Uint8Array, target: string) {
  const parts = readZipArchiveEntries(bytes), root = parseXml(new TextDecoder().decode(parts.get(target === "docx" ? "word/document.xml" : "content.xml")), {retainContent: true}), nodes = [...elements(root)];
  const styles = new Map(nodes.filter(n => n.name === "style:style").map(n => [attr(n, "style:name"), n]));
  const paragraphs = nodes.filter(n => n.name === (target === "docx" ? "w:p" : "text:p"));
  const text = (node: XmlElement): string => node.name === "w:pPr" ? "" : node.name === "w:tab" || node.name === "text:tab" ? "\t" : node.name === "text:s" ? " ".repeat(Number(attr(node, "text:c") ?? 1)) : node.content.map(c => c.kind === "element" ? text(c) : c.kind === "text" ? c.text : "").join("");
  return {paragraphs: paragraphs.map(text), nativeTabs: nodes.filter(n => n.name === (target === "docx" ? "w:tab" : "text:tab") && !attr(n, "w:pos")).length,
    stops: paragraphs.map(p => {
      const properties = target === "docx" ? p.children.find(n => n.name === "w:pPr") : styles.get(attr(p, "text:style-name"))?.children.find(n => n.name === "style:paragraph-properties");
      return (properties?.children.find(n => n.name === (target === "docx" ? "w:tabs" : "style:tab-stops"))?.children ?? []).filter(n => attr(n, "w:val") !== "clear").map(n => target === "docx" ? {val: attr(n, "w:val"), pos: attr(n, "w:pos"), leader: attr(n, "w:leader") ?? "none"} : Object.fromEntries(n.attributes.map(a => [a.localName, a.value])));
    })};
}
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
for (const route of ["command", "sync", "async", "file"] as const)
for (const sample of recorded.records.filter(r => route === "command" || route === "sync" ? true : r.variant === "left-two"))
it(`preserves recorded left stops in ${sample.target}: ${sample.variant} (${route})`, async () => {
  const input = encode(sample.rtf), original = input.slice(), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--headless", "--convert-to", sample.target, "/input.rtf"];
    if (route === "sync" && sample.target === "odt") {
      const previous = encode("previous ODT"); files.set("/input.odt", previous);
      assert.equal(runSofficeCliSync(args, files).exitCode, 1);
      assert.deepEqual(files.get("/input.odt"), previous);
      assert.deepEqual(files.get("/input.rtf"), original);
      return;
    }
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal, ...createCommandArguments(args), stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : undefined);
    const output = route === "sync" || route === "async" ? files.get(`/input.${sample.target}`)! : await readFuseFile(fs, `/input.${sample.target}`);
    assert.deepEqual(files.get("/input.rtf"), original); assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    if (sample.glyphs) {
      const pdf = PdfDocument.load(output), glyphs = pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode.trim()), expected = sample.glyphs.filter(g => g.c.trim());
      assert.equal(pdf.pageCount, 1);
      assert.equal(glyphs.map(g => g.unicode).join(""), expected.map(g => g.c).join(""));
      for (const [i, glyph] of glyphs.entries()) {
        assert.ok(Math.abs(glyph.matrix[4] - expected[i]!.x) < 0.06, `glyph ${i} x: ${glyph.matrix[4]} vs ${expected[i]!.x}`);
        assert.ok(Math.abs(792 - glyph.baselineY - expected[i]!.y) < 0.06, `glyph ${i} y`);
      }
    } else assert.deepEqual(inspect(output, sample.target), {paragraphs: sample.paragraphs, stops: sample.stops, nativeTabs: sample.nativeTabs});
  } finally {await fs.destroy();}
});

for (const route of ["sync", "async"] as const)
it(`keeps left stops ordered, scoped and fixed at first paragraph content (${route})`, async () => {
  const input = encode(String.raw`{\rtf1\ansi\tx2880\tx1440\tx1440 A\tab B\par{\pard\tx1800 C\tab D\par}E\tab F\par\pard G\tab H\par\tx721\par\pard\tx1440 I\tx2880\tab J\par K\tab L\par}`);
  const files = new Map([["/input.rtf", input]]), args = ["--convert-to", "docx", "/input.rtf"];
  const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0);
  const actual = inspect(files.get("/input.docx")!, "docx");
  assert.deepEqual(actual.stops.map(stops => stops.map(s => s.pos)), [["1440", "2880"], ["1800"], ["1440", "2880"], [], ["721"], ["1440"], ["1440", "2880"]]);
  assert.deepEqual(actual.paragraphs, ["A\tB", "C\tD", "E\tF", "G\tH", "", "I\tJ", "K\tL"]);
  assert.deepEqual(files.get("/input.rtf"), input);
});

for (const mode of ["success", "input limit", "output limit", "cancel", "publish", "tab limit"] as const)
it(`bounds DOCX left-stop output and cleans up on ${mode}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), handles = new Set<unknown>();
  const stops = mode === "tab limit" ? Array.from({length: 65}, (_, i) => `\\tx${(i + 1) * 20}`).join("") : String.raw`\tx1440\tx2880`;
  const input = encode(String.raw`{\rtf1\ansi\pard` + stops + String.raw` A\tab B\tab C\par\pard D\par}`), saved = encode("previous DOCX");
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (mode === "cancel" && new TextDecoder().decode(bytes).includes("<w:tabs>")) controller.abort(failure);
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async open(...args: Parameters<typeof backing.open>) {const handle = await backing.open(...args); handles.add(handle); return handle;},
    async release(...args: Parameters<typeof backing.release>) {handles.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 65536); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {
      assert.ok(args[3].length <= 65536);
      return backing.write!(...args);
    },
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "publish") throw failure; return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.rtf", input); await writeFuseFile(backing, "/input.docx", saved);
    const operation = runSofficeFileCli(["--convert-to", "docx", "/input.rtf"], {filesystem: fs, signal: controller.signal, ...sinks, limits: mode === "input limit" ? {maxInputBytes: input.length - 1} : mode === "output limit" ? {maxOutputBytes: 1} : {}});
    if (mode === "success") assert.equal((await operation).exitCode, 0);
    else {
      await assert.rejects(operation, error => mode.endsWith("limit") ? error instanceof RangeError || error instanceof Error && error.message.includes("more than 64 stops") : error === failure);
      assert.deepEqual(await readFuseFile(backing, "/input.docx"), saved);
    }
    if (mode === "tab limit") {
      const files = new Map([["/input.rtf", input], ["/input.docx", saved]]);
      assert.equal(runSofficeCliSync(["--convert-to", "docx", "/input.rtf"], files).exitCode, 1);
      assert.deepEqual(files.get("/input.docx"), saved);
    }
    assert.equal(handles.size, 0); assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.docx", "input.rtf"]);
  } finally {await backing.destroy();}
});

it("keeps both left stops when reopening the editable DOCX as PDF", async () => {
  const sample = recorded.records.find(r => r.target === "docx" && r.variant === "left-two")!;
  const input = encode(sample.rtf), files = new Map([["/input.rtf", input]]);
  assert.equal((await runSofficeCli(["--convert-to", "docx", "/input.rtf"], files)).exitCode, 0);
  const docx = files.get("/input.docx")!.slice();
  assert.equal((await runSofficeCli(["--convert-to", "pdf", "/input.docx"], files)).exitCode, 0);
  const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode.trim());
  assert.equal(glyphs.map(g => g.unicode).join(""), "ABCSECOND.");
  for (const [i, offset] of [0, 72, 144, 0].entries()) assert.ok(Math.abs(glyphs[i]!.matrix[4] - glyphs[0]!.matrix[4] - offset) < 0.06);
  assert.deepEqual(files.get("/input.docx"), docx); assert.deepEqual(files.get("/input.rtf"), input);
});
