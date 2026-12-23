import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { RetainedRtfText } from "./retained-rtf.js";

const document = (body: string) => String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0\fswiss Arial;}}\paperw12240\paperh15840\margl1440\margr1440\margt1440\margb1440\f0\fs24 ${body}}`;
const routes = ["sync", "async", "file", "command"] as const;
async function convert(body: string, route: typeof routes[number]) {
  const input = new TextEncoder().encode(document(body)), original = input.slice();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.rtf"];
  let output: Uint8Array;
  if (route === "sync" || route === "async") {
    const files = new Map([["/input.rtf", input]]);
    const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.rtf"), original);
    output = files.get("/output/input.pdf")!;
  } else {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.rtf", input);
      let diagnostic = "";
      const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }}};
      const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io
      });
      assert.equal(result.exitCode, 0, diagnostic);
      assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
      output = await readFuseFile(fs, "/output/input.pdf");
    } finally { await fs.destroy(); }
  }
  const pdf = PdfDocument.load(output);
  return Array.from({length: pdf.pageCount}, (_, index) => {
    const glyphs = pdf.getPage(index).evaluateDisplayList().glyphs;
    const lines = new Map<number, (typeof glyphs)[number][]>();
    for (const glyph of glyphs) {
      if (!lines.has(glyph.baselineY)) lines.set(glyph.baselineY, []);
      lines.get(glyph.baselineY)!.push(glyph);
    }
    return [...lines.values()].map(line => ({text: line.map(g => g.unicode).join(""), y: line[0]!.baselineY, sizes: line.map(g => g.fontSize)}));
  });
}
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 0.002, `${actual} != ${expected}`);

// Recorded LibreOffice WASM 24.8.8.0.0 baselines, measured from the page top:
// normal 83.25/97.05/110.85; exact24 91.2/115.2/139.2; double 83.25/110.85/138.45.
// Both renderers cover every spacing case; adapters retain exact and grouped spacing.
for (const route of routes) {
  for (const [name, controls, first, pitch] of [
    ["normal", "", 83.25, 13.8],
    ["exact", String.raw`\sl-480\slmult0`, 91.2, 24],
    ["double", String.raw`\sl480\slmult1`, 83.25, 27.6],
    ["minimum", String.raw`\sl480\slmult0`, 93.45, 24],
    ["single reset", String.raw`\sl480\slmult1\sl0`, 83.25, 13.8]
  ] as const) if (route === "sync" || route === "command" || name === "exact") it(`honors RTF ${name} first baseline and every line advance (${route})`, async () => {
    const pages = await convert(String.raw`\pard${controls} Alpha\line Beta\line Gamma\par`, route);
    assert.equal(pages.length, 1);
    assert.deepEqual(pages[0]!.map(line => line.text), ["Alpha", "Beta", "Gamma"]);
    pages[0]!.forEach((line, index) => { near(line.y, 792 - first - pitch * index); assert.ok(line.sizes.every(size => size === 12)); });
  });

  if (route === "sync" || route === "command") it(`scopes RTF paragraph gaps independently of line spacing and pard (${route})`, async () => {
    const pages = await convert(String.raw`\pard\sb120\sa200\sl480\slmult1 A\line B\par C\line D\par\pard E\line F\par`, route);
    assert.deepEqual(pages[0]!.map(line => line.text), ["A", "B", "C", "D", "E", "F"]);
    // 6pt before A; 10pt after plus 6pt before C; pard clears all four controls.
    [714 - 11.25, 714 - 11.25 - 27.6, 714 - 11.25 - 55.2 - 16,
      714 - 11.25 - 82.8 - 16, 714 - 11.25 - 110.4 - 26, 714 - 11.25 - 124.2 - 26]
      .forEach((y, index) => near(pages[0]![index]!.y, y));
  });

  if (route === "sync" || route === "command") for (const [controls, first, pitch] of [
    [String.raw`\sl-480\slmult0`, 91.2, 24],
    [String.raw`\sl480\slmult0`, 105.8, 41.4]
  ] as const) it(`keeps exact spacing fixed while minimum spacing grows for tall inline text (${route}, ${controls})`, async () => {
    const pages = await convert(String.raw`${controls} small{\fs72 A}\line small{\fs72 B}\line small{\fs72 C}`, route);
    assert.deepEqual(pages[0]!.map(line => line.text), ["smallA", "smallB", "smallC"]);
    pages[0]!.forEach((line, index) => { near(line.y, 792 - first - pitch * index); assert.deepEqual(line.sizes, [12, 12, 12, 12, 12, 36]); });
  });

  if (route === "sync" || route === "command") it(`retains proportional spacing across many wrapped lines without drift (${route})`, async () => {
    // A narrow page keeps many wrapped lines without a large glyph payload.
    const body = Array(12).fill("Word").join(" ");
    const pages = await convert(String.raw`\paperw3840\sl360\slmult1 ${body}`, route);
    assert.equal(pages.length, 1);
    const lines = pages[0]!;
    assert.ok(lines.length > 10);
    assert.equal(lines.map(line => line.text.trimEnd()).join(" "), body);
    lines.forEach((line, index) => near(line.y, 708.75 - 20.7 * index));
  });

  it(`restores grouped spacing, preserves plain, and resets pard (${route})`, async () => {
    const pages = await convert(String.raw`\sl480\slmult1 A\line B\par{\sl-480\slmult0 C\line D\par}E\plain\line F\par\pard G\line H`, route);
    const lines = pages[0]!;
    assert.deepEqual(lines.map(line => line.text), ["A", "B", "C", "D", "E", "F", "G", "H"]);
    for (const [index, gap] of [[0, 27.6], [2, 24], [4, 27.6], [6, 13.8]] as const) near(lines[index]!.y - lines[index + 1]!.y, gap);
  });
}

it("retains RTF spacing in bounded storage across nested groups and multiple inputs", async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  try {
    const source = new TextEncoder().encode(document(String.raw`\sl-480\slmult0\sb120\sa200 ${"{".repeat(260)}\sl480\slmult1\sb240\sa60 A\line B\par${"}".repeat(260)}C\line D\par\pard E`));
    const text = new RetainedRtfText(storage, signal);
    const snapshot = await text.retain(await storage.append(source), source.length, true);
    assert.equal(snapshot.count, 3);
    assert.deepEqual(await text.lineSpacing(snapshot, 0), {line: 480, rule: "auto"});
    assert.deepEqual(await text.lineSpacing(snapshot, 1), {line: 480, rule: "exact"});
    assert.equal(await text.lineSpacing(snapshot, 2), undefined);
    assert.deepEqual(await text.paragraphSpacing(snapshot, 0), {before: 12, after: 3, context: {style: 0n, enabled: false}});
    assert.deepEqual(await text.paragraphSpacing(snapshot, 1), {before: 6, after: 10, context: {style: 0n, enabled: false}});
    assert.deepEqual(await text.paragraphSpacing(snapshot, 2), {before: 0, after: 0, context: {style: 0n, enabled: false}});
    const other = new TextEncoder().encode(document("Ordinary"));
    const second = await text.retain(await storage.append(other), other.length, true);
    assert.equal(await text.lineSpacing(second, 0), undefined);
    assert.deepEqual(await text.paragraphSpacing(second, 0), {before: 0, after: 0, context: {style: 0n, enabled: false}});
  } finally { await storage.close(); await fs.destroy(); }
});

for (const failure of ["cancellation", "output limit"] as const) it(`preserves spaced RTF source and prior output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = new TextEncoder().encode(document(String.raw`\sl480\slmult1 A\line B`)), previous = Uint8Array.of(1, 2, 3);
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.pdf", previous);
    if (failure === "cancellation") controller.abort();
    const command = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {});
    await assert.rejects(async () => command.execute({command: command.name, cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.rtf"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally { await fs.destroy(); }
});
