import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./html-pre-spacing-cases.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM with pinned fonts,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Only the closing
// PRE paragraph gets the default 14.15pt lower gap; internal lines stay tight.
// Authored top and bottom margins apply to every source-line paragraph.
// Percentage and unitless line heights scale the current font's natural pitch.
// Point-valued heights are minimums: 24pt grows to 34pt with a 30pt font.
for (const sample of cases) test(`HTML pre spacing matches recorded Writer output: ${sample.name}`, async () => {
  const input = new TextEncoder().encode(sample.html), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.html", input);
    for (const format of ["txt", "pdf"]) {
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", format, "--outdir", "/output", "/input.html"]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
      assert.equal(result.exitCode, 0);
      const output = await readFuseFile(fs, `/output/input.${format}`);
      if (format === "txt") assert.equal(new TextDecoder().decode(output), sample.text);
      else {
        const pdf = PdfDocument.load(output), page = pdf.getPage(0);
        assert.equal(pdf.pageCount, 1);
        const lines = new Map<number, string>();
        for (const glyph of page.evaluateDisplayList().glyphs) {
          lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
        }
        assert.deepEqual([...lines.values()], sample.text.trimEnd().split("\n").filter(Boolean));
        assert.deepEqual([...lines.keys()].map(y => Math.round((page.height - y) * 100) / 100), sample.baselines);
      }
      assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    }
  } finally {await fs.destroy();}
});

for (const failure of ["input limit", "output limit", "cancel"] as const) test(`HTML pre minimum spacing keeps output atomic on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel pre spacing");
  const input = new TextEncoder().encode(cases.find(sample => sample.name === "span-line24")!.html);
  const previous = new TextEncoder().encode("previous PDF"), handles = new Set<unknown>();
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {handles.delete(args[1]); return fs.release(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.html", input); await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.html"], {
      filesystem, signal: controller.signal,
      limits: failure === "input limit" ? {maxInputBytes: input.length - 1} : failure === "output limit" ? {maxOutputBytes: 1} : {},
      stderr: {async write() {}}, stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}
    }), failure === "cancel" ? reason : {name: "RangeError"});
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.html", "input.pdf"]);
  } finally {await fs.destroy();}
});

for (const property of ["top", "bottom"] as const) for (const [name, content, betaShift, afterShift] of [
  ["blank and terminal lines", "Alpha\n\n<b>Beta</b>\n\n", 28, 56],
  ["soft wraps and inline size", `<i>${"Long ".repeat(30)}</i>\n<span style="font-size:14pt">Beta</span>`, 14, 28]
] as const) test(`HTML pre ${property} margins preserve ${name} and reset at the next block`, () => {
  const outputs = [0, 14].map(margin => {
    const input = new TextEncoder().encode(`<p>Before</p><pre style="margin-${property}:${margin}pt">${content}</pre>` +
      "<p>After</p><pre>Gamma\nDelta</pre>");
    const files = new Map([["/input.html", input]]);
    const result = runSofficeCliSync(["--convert-to", "pdf", "/input.html"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.html"), input);
    const pdf = PdfDocument.load(files.get("/input.pdf")!);
    assert.equal(pdf.pageCount, 1);
    const lines = new Map<number, {text: string; fonts: string[]; sizes: number[]}>();
    for (const glyph of pdf.getPage(0).evaluateDisplayList().glyphs) {
      if (!lines.has(glyph.baselineY)) lines.set(glyph.baselineY, {text: "", fonts: [], sizes: []});
      const line = lines.get(glyph.baselineY)!;
      line.text += glyph.unicode;
      line.fonts.push(glyph.fontName);
      line.sizes.push(glyph.fontSize);
    }
    return [...lines].map(([baseline, line]) => ({baseline, ...line}));
  });
  assert.ok(outputs[0]!.length >= 6);
  assert.equal(outputs[1]!.length, outputs[0]!.length);
  for (const [index, {baseline, ...line}] of outputs[0]!.entries()) {
    const {baseline: shifted, ...actual} = outputs[1]![index]!;
    assert.deepEqual(actual, line);
    const delta = ["After", "Gamma", "Delta"].includes(line.text) ? afterShift
      : (line.text === "Beta" ? betaShift : 0) + (property === "top" && line.text !== "Before" ? 14 : 0);
    assert.ok(Math.abs(baseline - shifted - delta) < 0.01, `${line.text}: ${property} margin displacement`);
  }
});
