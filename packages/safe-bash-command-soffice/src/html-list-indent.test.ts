import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync} from "./index.js";
import {parseHtmlBlocks} from "./html.js";

// Recorded LibreOffice WASM 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// Resolved ODT list properties: 709 twips per level, -283 twips first line.
// Bare items inherit 115% Text Body leading and zero intermediate lower margins.
// The final outer item restores Text Body's 283-twip lower margin.
// Authored 24pt minimum leading starts the first item at 79.75pt, then advances
// by 24pt per line and 27.95pt to the following ordinary paragraph.
// Compare relative positions; label fonts are separate.
const words = Array.from({length: 80}, (_, i) => `W${String(i + 1).padStart(2, "0")}`).join(" ");
const items = "<li>Alpha</li><li>Beta</li><li>Gamma</li>";
const cases = [
  {name: "plain", body: "<p>Alpha</p><p>Beta</p><p>Gamma</p>", text: "Alpha Beta Gamma", plain: true},
  {name: "decimal", body: `<ol>${items}</ol>`, text: "1. Alpha 2. Beta 3. Gamma"},
  {name: "bullets", body: `<ul>${items}</ul>`, text: "• Alpha • Beta • Gamma"},
  {name: "wrapped", body: `<ol><li>Alpha ${words}</li><li>Beta</li><li>Gamma</li></ol>`, text: `1. Alpha ${words} 2. Beta 3. Gamma`},
  {name: "br", body: "<ol><li>Alpha<br>Second<br>Third</li><li>Beta</li><li>Gamma</li></ol>", text: "1. Alpha Second Third 2. Beta 3. Gamma"},
  {name: "nested", body: "<ol><li>Alpha<ol><li>ChildOne</li><li>ChildTwo</li></ol>Tail</li><li>Beta</li><li>Gamma</li></ol>", text: "1. Alpha 1. ChildOne 2. ChildTwo Tail 2. Beta 3. Gamma"},
  {name: "successive", body: `<ol>${items}</ol><ol><li>NextOne</li><li>NextTwo</li></ol>`, text: "1. Alpha 2. Beta 3. Gamma 1. NextOne 2. NextTwo"},
  {name: "courier", body: `<ol style="font-family:Courier New;font-size:12pt">${items}</ol>`, text: "1. Alpha 2. Beta 3. Gamma"},
  {name: "list line height", body: `<ol style="line-height:24pt">${items}</ol>`, text: "1. Alpha 2. Beta 3. Gamma"},
  {name: "item line height", body: `<ol>${items.replaceAll("<li>", '<li style="line-height:24pt">')}</ol>`, text: "1. Alpha 2. Beta 3. Gamma"},
  {name: "bullet line height", body: `<ul style="line-height:24pt">${items}</ul>`, text: "• Alpha • Beta • Gamma"},
  {name: "inherited line height", body: `<div style="line-height:24pt"><ol>${items}</ol></div>`, text: "1. Alpha 2. Beta 3. Gamma"},
  {name: "wrapped line height", body: `<ol style="line-height:24pt"><li>Alpha ${words}</li><li>Beta</li><li>Gamma</li></ol>`, text: `1. Alpha ${words} 2. Beta 3. Gamma`},
  {name: "br line height", body: '<ol style="line-height:24pt"><li>Alpha<br>Second<br>Third</li><li>Beta</li><li>Gamma</li></ol>', text: "1. Alpha Second Third 2. Beta 3. Gamma"},
  {name: "paragraphs", body: "<ol><li><p>Alpha</p></li><li><p>Beta</p></li><li><p>Gamma</p></li></ol>", text: "1. Alpha 2. Beta 3. Gamma"},
  {name: "paragraph line height", body: '<ol><li><p style="line-height:24pt;margin-bottom:0pt">Alpha</p></li><li><p style="line-height:24pt;margin-bottom:0pt">Beta</p></li><li><p style="line-height:24pt;margin-bottom:0pt">Gamma</p></li></ol>', text: "1. Alpha 2. Beta 3. Gamma"},
  {name: "counter values", body: '<ol start="7"><li>Alpha</li><li value="3">Beta</li><li>Gamma</li></ol>', text: "7. Alpha 3. Beta 4. Gamma"}
];

for (const route of ["sync", "async", "command"] as const) for (const sample of route === "sync" ? cases : cases.filter(sample => ["wrapped", "nested", "bullets", "br", "list line height"].includes(sample.name))) {
  test(`HTML PDF retains list indentation: ${sample.name} (${route})`, async () => {
    const input = new TextEncoder().encode(`<p>Before</p>${sample.body}<p>After</p>`);
    const files = new Map([["/input.html", input]]), fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.html", input);
      const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"];
      const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files) :
        await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
          signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
          stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : undefined);
      assert.deepEqual(route === "command" ? await readFuseFile(fs, "/input.html") : files.get("/input.html"), input);
      const pdf = PdfDocument.load(route === "command" ? await readFuseFile(fs, "/output/input.pdf") : files.get("/output/input.pdf")!);
      assert.equal(pdf.pageCount, 1);
      const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
      const lines = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y));
      const text = lines.map(line => line.map(g => g.unicode).join("").trimEnd());
      assert.equal(text.join(" "), `Before ${sample.text} After`);
      if (sample.name === "wrapped") assert.ok(lines.length > 5, "all 80 words wrap onto indented continuation lines");
      const origin = lines[0]![0]!.matrix[4];
      for (const [i, line] of lines.entries()) {
        const value = text[i]!, label = value.includes(". ") || value.startsWith("• ");
        const level = value.includes("Child") ? 2 : 1;
        const indent = sample.plain || i === 0 || i === lines.length - 1 ? 0 : level * 35.45;
        assert.ok(Math.abs(line[0]!.matrix[4] - origin - (indent - (label ? 14.15 : 0))) < 0.01, `${value}: marker/continuation indent`);
        if (label) {
          const start = value.indexOf(" ") + 1;
          // The recorded 12pt Courier label is 14.4pt wide, exceeding the
          // 14.15pt hanging gap by 0.25pt; the text follows its painted width.
          const overflow = sample.name === "courier" ? 0.25 : 0;
          assert.ok(Math.abs(line[start]!.matrix[4] - origin - indent - overflow) < 0.01, `${value}: text indent`);
        }
      }
      if (sample.plain || sample.name === "paragraphs")
        for (let i = 1; i < lines.length; i++) assert.ok(Math.abs(lines[i - 1]![0]!.baselineY - lines[i]![0]!.baselineY - 30) < 0.01);
      if (sample.name === "paragraph line height")
        assert.deepEqual(lines.slice(1).map((line, i) => Math.round((lines[i]![0]!.baselineY - line[0]!.baselineY) * 100) / 100), [40.2, 24, 24, 13.8]);
      if (["list line height", "item line height", "bullet line height", "inherited line height", "wrapped line height", "br line height"].includes(sample.name)) {
        assert.ok(Math.abs(pdf.getPage(0).height - lines[1]![0]!.baselineY - 79.75) < 0.01, "first item baseline");
        for (let i = 2; i < lines.length; i++) {
          const advance = lines[i - 1]![0]!.baselineY - lines[i]![0]!.baselineY;
          assert.ok(Math.abs(advance - (text[i] === "After" ? 27.95 : 24)) < 0.01, `${text[i]}: baseline advance ${advance}`);
        }
      }
      if (["decimal", "bullets", "wrapped", "br", "nested", "successive", "courier", "counter values"].includes(sample.name)) {
        const pitch = sample.name === "courier" ? 15.6 : 15.85;
        for (let i = 2; i < lines.length; i++) {
          const expected = text[i] === "After" ? sample.name === "courier" ? 30.95 : 30 : text[i] === "1. NextOne" ? pitch + 14.15 : pitch;
          const advance = lines[i - 1]![0]!.baselineY - lines[i]![0]!.baselineY;
          assert.ok(Math.abs(advance - expected) < 0.01, `${text[i]}: baseline advance ${advance}, expected ${expected}`);
        }
      }
    } finally {await fs.destroy();}
  });
}

test("HTML list line-height restores ancestor scope after items, inner paragraphs and child lists", () => {
  for (const tag of ["ol", "ul"]) {
    const blocks = parseHtmlBlocks(`<${tag} style="line-height:24pt"><li style="line-height:36pt">Alpha<span style="line-height:48pt">Inline</span>` +
      `<${tag} style="line-height:12pt"><li>Child</li></${tag}>Tail<p style="line-height:18pt;margin-bottom:0pt">Paragraph</p>Restored</li>` +
      `<li>Beta</li><li style="line-height:200%">Gamma</li></${tag}><${tag}><li>Next</li></${tag}><p>After</p>`);
    const marker = tag === "ol" ? "1. " : "• ";
    assert.deepEqual(blocks.map(block => block.text), [marker + "AlphaInline", marker + "Child", "Tail", "Paragraph", "Restored",
      (tag === "ol" ? "2. " : "• ") + "Beta", (tag === "ol" ? "3. " : "• ") + "Gamma", marker + "Next", "After"]);
    assert.deepEqual(blocks.map(block => block.lineSpacing), [
      {line: 720, rule: "atLeast"}, {line: 240, rule: "atLeast"}, {line: 720, rule: "atLeast"},
      {line: 360, rule: "atLeast"}, {line: 720, rule: "atLeast"}, {line: 480, rule: "atLeast"},
      {line: 480, rule: "auto"}, {line: 276, rule: "auto"}, {line: 276, rule: "auto"}
    ]);
    assert.deepEqual(blocks.map(block => block.spaceAfter), [0, 0, 0, 0, 0, 0, 14.15, 14.15, 14.15]);
  }
});

test("HTML outer list gaps preserve explicit paragraph margins and list scope", () => {
  for (const margin of [0, 6, 24]) {
    const blocks = parseHtmlBlocks(`<ol><li>Alpha</li><li><p style="margin-bottom:${margin}pt">Beta</p></li></ol><p>After</p>`);
    assert.deepEqual(blocks.map(block => block.spaceAfter), [0, margin, 14.15]);
  }
  assert.deepEqual(parseHtmlBlocks("<ol><li>Alpha<ol><li>Child</li></ol></li></ol><p>After</p>").map(block => block.spaceAfter), [0, 14.15, 14.15]);
  assert.deepEqual(parseHtmlBlocks('<p style="margin-bottom:0pt">Before</p><ol></ol><p>After</p>').map(block => block.spaceAfter), [0, 14.15]);
  assert.deepEqual(parseHtmlBlocks("<dl><dd><ol><li>Alpha</li></ol>Tail</dd></dl>").map(block => block.spaceAfter), [0, undefined]);
});

test("HTML lists inside definitions retain Standard line metrics", () => {
  const files = new Map([["/input.html", new TextEncoder().encode("<dl><dt>Term</dt><dd><ol><li>Alpha<br>Second</li><li>Beta</li></ol></dd></dl><ol><li>Gamma</li><li>Delta</li></ol>")]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
  const lines = [...new Set(glyphs.map(g => g.baselineY))];
  assert.equal(lines.length, 6);
  for (const [index, pitch] of [[2, 13.8], [3, 13.8], [5, 15.85]] as const)
    assert.ok(Math.abs(lines[index - 1]! - lines[index]! - pitch) < 0.01, `line ${index}: ${lines}`);
});

for (const tag of ["ol", "ul"]) for (const align of ["left", "center", "right"] as const) for (const scope of ["container", "first", "second", "paragraph", "nested"]) {
  test(`HTML PDF restores ${tag} ${align} alignment at ${scope} scope`, () => {
    const style = `style="text-align:${align}"`;
    const html = `<p>Before</p><${tag} ${scope === "container" ? style : ""}><li ${scope === "first" ? style : ""}>` +
      (scope === "paragraph" ? `<p ${style}>Alpha</p>` : "Alpha") +
      (scope === "nested" ? `<${tag} ${style}><li>Child</li></${tag}>` : "") +
      `</li><li ${scope === "second" ? style : ""}>Beta</li><li>Gamma</li></${tag}><p>After</p>`;
    const files = new Map([["/input.html", new TextEncoder().encode(html)]]);
    const result = runSofficeCliSync(["--convert-to", "pdf", "/input.html"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
    const text = glyphs.map(g => g.unicode).join("");
    const origin = glyphs[0]!.matrix[4];
    const aligned = {left: [35.45, 35.45, 35.45, 70.9], center: [266.55, 270.2, 262.2, 285.6], right: [497.65, 505, 489, 500.35]}[align];
    for (const [i, word] of ["Alpha", "Beta", "Gamma", "Child"].entries()) {
      if (word === "Child" && scope !== "nested") continue;
      const active = scope === "container" || i === 0 && ["first", "paragraph"].includes(scope) || i === 1 && scope === "second" || i === 3;
      const offset = text.indexOf(word);
      assert.ok(offset >= 0, word);
      assert.ok(Math.abs(glyphs[offset]!.matrix[4] - origin - (active ? aligned[i]! : 35.45)) < 0.2, `${word}: recorded relative x`);
    }
    assert.ok(Math.abs(glyphs[text.indexOf("After")]!.matrix[4] - origin) < 0.01);
  });
}
