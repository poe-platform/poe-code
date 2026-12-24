import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import cases from "./html-pre-size-cases.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM with pinned fonts,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Repeated spaces and
// the closing lower margin are separate behaviors.
for (const sample of cases) test(`HTML pre size matches recorded Writer output: ${sample.name}`, async () => {
  const input = new TextEncoder().encode(sample.html), fs = createMemoryFuseFileSystem();
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  try {
    await writeFuseFile(fs, "/input.html", input);
    for (const format of ["pdf", "txt"]) {
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", format, "--outdir", "/output", "/input.html"]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
      assert.equal(result.exitCode, 0);
      const output = await readFuseFile(fs, `/output/input.${format}`);
      if (format === "txt") assert.equal(new TextDecoder().decode(output), sample.text);
      else {
        const pdf = PdfDocument.load(output);
        assert.equal(pdf.pageCount, 1);
        const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
        const lines = new Map<number, (typeof glyphs)[number][]>();
        for (const glyph of glyphs) {
          if (!lines.has(glyph.baselineY)) lines.set(glyph.baselineY, []);
          lines.get(glyph.baselineY)!.push(glyph);
        }
        assert.deepEqual([...lines.values()].map(line => [...new Set(line.map(g => g.fontSize))]), sample.sizes.map(size => [size]));
        if (sample.name !== "normal") assert.ok([...lines.values()].slice(1, -1).flat().every(g => g.fontName === "LiberationMono"));
        if (sample.baselines) {
          assert.deepEqual([...lines.keys()].slice(0, sample.baselines.length).map(y => Math.round((page.height - y) * 100) / 100), sample.baselines);
          assert.deepEqual([...lines.values()].map(line => line.map(g => g.unicode).join("")), sample.text.trimEnd().split("\n").filter(Boolean));
          assert.ok(glyphs.filter(g => g.fontSize === 10).every(g => g.fontName === "LiberationMono"));
        }
      }
      assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    }
  } finally {await fs.destroy();}
});

test("HTML pre default size preserves scoped emphasis and authored inline sizes", () => {
  const files = new Map([["/input.html", new TextEncoder().encode('<p>Before</p><pre>A<b>B</b><i>C</i><span style="font-size:14pt">D</span>E</pre><p>After</p>')]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "BeforeABCDEAfter");
  assert.deepEqual(glyphs.slice(6, 11).map(g => g.fontSize), [10, 10, 10, 14, 10]);
  assert.ok(glyphs[7]!.fontName.includes("Bold"));
  assert.ok(glyphs[8]!.fontName.includes("Italic") || glyphs[8]!.fontName.includes("Oblique"));
  assert.ok([...glyphs.slice(0, 6), ...glyphs.slice(11)].every(g => g.fontSize === 12));
});

for (const failure of ["output limit", "cancel"] as const) test(`HTML pre preserves source and existing output on ${failure}`, async () => {
  const input = new TextEncoder().encode(cases[1]!.html), saved = new TextEncoder().encode("previous PDF");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), cancelled = new Error("cancel pre publication");
  try {
    await writeFuseFile(fs, "/input.html", input);
    await writeFuseFile(fs, "/input.pdf", saved);
    await assert.rejects(async () => createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1000}} : {}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.html"]),
      signal: controller.signal, stdin: toByteSource(""),
      stdout: {async write() {if (failure === "cancel") controller.abort(cancelled);}}, stderr: {async write() {}}
    }), failure === "output limit" ? /limit/i : (error: unknown) => error === cancelled);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), saved);
  } finally {await fs.destroy();}
});
