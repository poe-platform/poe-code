import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import right from "./fixtures/rtf-right-tabs.json" with {type: "json"};
import center from "./fixtures/rtf-center-tabs.json" with {type: "json"};
import decimal from "./fixtures/rtf-decimal-tabs.json" with {type: "json"};
import dotted from "./fixtures/rtf-dotted-tabs.json" with {type: "json"};
import underline from "./fixtures/rtf-underline-tabs.json" with {type: "json"};
import hyphen from "./fixtures/rtf-hyphen-tabs.json" with {type: "json"};
import middleDot from "./fixtures/rtf-middle-dot-tabs.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspect(bytes: Uint8Array, target: string) {
  const parts = readZipArchiveEntries(bytes), root = parseXml(new TextDecoder().decode(parts.get(target === "docx" ? "word/document.xml" : "content.xml")), {retainContent: true}), nodes = [...elements(root)];
  assert.ok(!nodes.some(n => n.name === "w:jc" && attr(n, "w:val") === "center" || attr(n, "fo:text-align") === "center"), "tab alignment must not center the paragraph");
  const styles = new Map(nodes.filter(n => n.name === "style:style").map(n => [attr(n, "style:name"), n]));
  const paragraphs = nodes.filter(n => n.name === (target === "docx" ? "w:p" : "text:p"));
  const appliedStyles = nodes.flatMap(n => styles.get(attr(n, "text:style-name"))?.children ?? []);
  assert.ok(!nodes.some(n => n.name === "w:u") && !appliedStyles.some(n => attr(n, "style:text-underline-style") && attr(n, "style:text-underline-style") !== "none"), "tab leaders must not underline body text");
  const text = (node: XmlElement): string => node.name === "w:pPr" ? "" : node.name === "w:tab" || node.name === "text:tab" ? "\t" : node.name === "text:s" ? " ".repeat(Number(attr(node, "text:c") ?? 1)) : node.content.map(c => c.kind === "element" ? text(c) : c.kind === "text" ? c.text : "").join("");
  return {paragraphs: paragraphs.map(text), nativeTabs: nodes.filter(n => n.name === (target === "docx" ? "w:tab" : "text:tab") && !attr(n, "w:pos")).length,
    stops: paragraphs.map(p => {
      const properties = target === "docx" ? p.children.find(n => n.name === "w:pPr") : styles.get(attr(p, "text:style-name"))?.children.find(n => n.name === "style:paragraph-properties");
      return (properties?.children.find(n => n.name === (target === "docx" ? "w:tabs" : "style:tab-stops"))?.children ?? []).filter(n => attr(n, "w:val") !== "clear").map(n => target === "docx" ? {val: attr(n, "w:val"), pos: attr(n, "w:pos"), leader: attr(n, "w:leader") ?? "none"} : Object.fromEntries(n.attributes.map(a => [a.localName, a.value])));
    })};
}
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
for (const [alignment, control, recorded] of [["right", "tqr", right], ["center", "tqc", center], ["decimal", "tqdec", decimal], ["left", "tldot", dotted], ["left", "tlul", underline], ["left", "tlhyph", hyphen], ["left", "tlmdot", middleDot]] as const) {
  const feature = control === "tldot" ? "dotted" : control === "tlul" ? "underline" : control === "tlhyph" ? "hyphen" : control === "tlmdot" ? "middle-dot" : alignment;
  const leader = control === "tldot" ? "dot" : control === "tlul" ? "underscore" : control === "tlhyph" ? "hyphen" : control === "tlmdot" ? "middleDot" : "none";
  for (const route of ["command", "sync", "async", "file"] as const)
  for (const sample of recorded.records.filter(r => route === "command" || route === "sync" || r.target === "docx"))
  it(`preserves recorded ${feature} stops in ${sample.target} (${route})`, async () => {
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
      if (sample.target === "pdf") {
        const pdf = PdfDocument.load(output), glyphs = pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode.trim()), expected = sample.glyphs.filter(g => g.c.trim());
        assert.equal(pdf.pageCount, 1);
        assert.equal(glyphs.map(g => g.unicode).join(""), expected.map(g => g.c).join(""));
        // Leader portions retain the separately owned 0.1pt PDF origin offset.
        for (const [i, glyph] of glyphs.entries()) {
          assert.ok(Math.abs(glyph.matrix[4] - expected[i]!.x) < (leader !== "none" ? 0.11 : 0.06), `glyph ${i} x: ${glyph.matrix[4]} vs ${expected[i]!.x}`);
          assert.ok(Math.abs(792 - glyph.baselineY - expected[i]!.y) < 0.06, `glyph ${i} y`);
        }
      } else assert.deepEqual(inspect(output, sample.target), {paragraphs: sample.paragraphs, stops: sample.stops, nativeTabs: sample.nativeTabs});
    } finally {await fs.destroy();}
  });

  for (const route of ["sync", "async"] as const)
  it(`scopes ${feature} stops to the authored position and restores paragraph defaults (${route})`, async () => {
    const input = encode(String.raw`{\rtf1\ansi\tqr\tx2880\tx4320 A\tab B\tab C\par{\pard\tx1440 D\tab E\par}F\tab G\par\pard H\tab I\par\tqr\pard\tx2880 J\tab K\par\tqr\tx2880\tx2880 L\tab M\par}`.replaceAll("\\tqr", `\\${control}`));
    const files = new Map([["/input.rtf", input]]), args = ["--convert-to", "docx", "/input.rtf"];
    assert.equal((route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files)).exitCode, 0);
    const actual = inspect(files.get("/input.docx")!, "docx");
    assert.deepEqual(actual.stops.map(stops => stops.map(s => [s.val, s.pos])), [
      [[alignment, "2880"], ["left", "4320"]], [["left", "1440"]], [[alignment, "2880"], ["left", "4320"]], [], [["left", "2880"]], [["left", "2880"]]
    ]);
    assert.deepEqual(actual.stops.map(stops => stops.map(s => s.leader)), [
      [leader, "none"], ["none"], [leader, "none"], [], ["none"], ["none"]
    ]);
    assert.deepEqual(actual.paragraphs, ["A\tB\tC", "D\tE", "F\tG", "H\tI", "J\tK", "L\tM"]);
    assert.deepEqual(files.get("/input.rtf"), input);
  });

  for (const mode of ["success", "input limit", "output limit", "cancel", "publish", "tab limit"] as const)
  it(`bounds ${feature}-stop output and cleans up on ${mode}`, async t => {
    const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), handles = new Set<unknown>();
    const stops = mode === "tab limit" ? Array.from({length: 65}, (_, i) => `\\tqr\\tx${(i + 1) * 20}`).join("") : String.raw`\tqr\tx2880`;
    const input = encode((String.raw`{\rtf1\ansi\pard` + stops + String.raw` A\tab B\par\pard C\par}`).replaceAll("\\tqr", `\\${control}`)), saved = encode("previous DOCX");
    const write = PagedStorage.prototype.write;
    t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
      if (mode === "cancel" && new TextDecoder().decode(bytes).includes(`<w:tab w:val="${alignment}"`)) controller.abort(failure);
      return write.call(this, position, bytes);
    });
    const fs = {...backing,
      async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); handles.add(entry.fh); return entry;},
      async open(...args: Parameters<typeof backing.open>) {const handle = await backing.open(...args); handles.add(handle); return handle;},
      async release(...args: Parameters<typeof backing.release>) {handles.delete(args[1]); return backing.release(...args);},
      async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 65536); return backing.read(...args);},
      async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 65536); return backing.write!(...args);},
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
      assert.equal(handles.size, 0); assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
      assert.deepEqual((await readFuseDirectory(backing, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.docx", "input.rtf"]);
    } finally {await backing.destroy();}
  });

  for (const target of ["docx", "odt"] as const)
  for (const route of leader !== "none" ? ["sync", "async"] as const : ["async"] as const)
  it(`keeps the recorded ${feature} glyph offsets when reopening ${target} as PDF (${route})`, async () => {
    const sample = recorded.records.find(r => r.target === target)!;
    const input = encode(sample.rtf), files = new Map([["/input.rtf", input]]);
    assert.equal((await runSofficeCli(["--convert-to", target, "/input.rtf"], files)).exitCode, 0);
    const editable = files.get(`/input.${target}`)!.slice();
    const args = ["--convert-to", "pdf", `/input.${target}`];
    assert.equal((route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files)).exitCode, 0);
    const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode.trim()), expected = sample.glyphs.filter(g => g.c.trim());
    // Shaped text and generated leaders are separate PDF paint operations.
    if (leader !== "none") glyphs.sort((a, b) => Math.round(b.baselineY * 10) - Math.round(a.baselineY * 10) || a.matrix[4] - b.matrix[4]);
    assert.equal(glyphs.map(g => g.unicode).join(""), expected.map(g => g.c).join(""));
    // Tab placement is relative to the body origin; ODT page-margin export and
    // the leader portion's 0.1pt PDF origin offset are separate.
    for (const [i, glyph] of glyphs.entries()) {
      const offset = glyph.matrix[4] - glyphs[0]!.matrix[4], reference = expected[i]!.x - expected[0]!.x;
      assert.ok(Math.abs(offset - reference) < (leader !== "none" ? 0.11 : 0.06), `glyph ${i} offset: ${offset} vs ${reference}`);
    }
    assert.deepEqual(files.get(`/input.${target}`), editable); assert.deepEqual(files.get("/input.rtf"), input);
  });
}

for (const [control, leader] of [["tlth", "underscore"], ["tlhyph", "hyphen"], ["tlmdot", "middleDot"]] as const)
for (const route of ["sync", "async"] as const)
it(`restores pending alignment and ${control} leader after groups (${route})`, async () => {
  const input = encode(String.raw`{\rtf1\ansi\tqr\tlth{\tldot\tx1440 A\tab B\par}\tx2880 C\tab D\par\tx4320 E\tab F\par\pard G\tab H\par}`.replaceAll("\\tlth", `\\${control}`));
  const files = new Map([["/input.rtf", input]]), args = ["--convert-to", "docx", "/input.rtf"];
  assert.equal((route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files)).exitCode, 0);
  assert.deepEqual(inspect(files.get("/input.docx")!, "docx"), {
    paragraphs: ["A\tB", "C\tD", "E\tF", "G\tH"], nativeTabs: 4,
    stops: [
      [{val: "right", pos: "1440", leader: "dot"}],
      [{val: "right", pos: "2880", leader}],
      [{val: "right", pos: "2880", leader}, {val: "left", pos: "4320", leader: "none"}], []
    ]
  });
  assert.deepEqual(files.get("/input.rtf"), input);
});
