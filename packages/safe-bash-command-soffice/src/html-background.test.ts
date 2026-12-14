import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { parseHtmlBlocks } from "./html.js";

const paragraph = (body: string) => `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><p style="font-family:Arial;font-size:12pt;margin:0">${body}</p></body></html>`;

async function convert(html: string, route: "command" | "file" | "async" | "sync") {
  const input = new TextEncoder().encode(html), fs = createMemoryFuseFileSystem(), files = new Map([["/input.html", input]]);
  await writeFuseFile(fs, "/input.html", input);
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"];
  let diagnostic = "";
  const stdout = { async write() {} }, stderr = { async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); } };
  const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files) :
    route === "file" ? await runSofficeFileCli(args, { filesystem: fs, stdout, stderr }) :
      await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr });
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
  assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
  assert.deepEqual(files.get("/input.html"), input);
  return PdfDocument.load(route === "command" || route === "file" ? await readFuseFile(fs, "/output/input.pdf") : files.get("/output/input.pdf")!);
}

for (const route of ["file", "sync"] as const) {
  test(`HTML backgrounds cover only styled glyphs across wrapping (${route})`, async () => {
    const target = "WWW ".repeat(16);
    const body = `Before <span style="background-color:#ffff00">${target}<span style="background-color:transparent">Clear</span> Restored <span style="background-color:rgb(0,255,255)">Cyan</span></span> After`;
    const display = (await convert(paragraph(body), route)).getPage(0).evaluateDisplayList();
    const plain = (await convert(paragraph(`Before ${target}Clear Restored Cyan After`), route)).getPage(0).evaluateDisplayList();
    // Native background runs restart their text position, but retain each
    // glyph's font, baseline, advance and relative bounds.
    const metrics = (glyphs: typeof display.glyphs) => glyphs.map(g => [g.unicode, g.fontName, g.fontSize, g.baselineY, g.color,
      Number(g.advanceWidth.toFixed(6)), Number((g.bbox[2] - g.bbox[0]).toFixed(6)), Number((g.bbox[3] - g.bbox[1]).toFixed(6))]);
    assert.deepEqual(metrics(display.glyphs), metrics(plain.glyphs), "backgrounds preserve searchable glyphs and relative metrics");
    const flags = [..."Before "].map(() => undefined as string | undefined)
      .concat([...target].map(() => "yellow"), [..."Clear"].map(() => undefined), [..." Restored "].map(() => "yellow"), [..."Cyan"].map(() => "cyan"), [..." After"].map(() => undefined));
    const source = `Before ${target}Clear Restored Cyan After`;
    let offset = 0;
    assert.ok(new Set(display.glyphs.map(g => g.baselineY)).size > 1);
    const highlightedLines = new Set<number>();
    for (const [i, glyph] of display.glyphs.entries()) {
      while (source[offset] === " " && glyph.unicode !== " ") offset++;
      assert.equal(glyph.unicode, source[offset]);
      const flag = flags[offset++];
      if (flag === "yellow") highlightedLines.add(glyph.baselineY);
      const x = glyph.matrix[4] + glyph.advanceWidth / 2;
      const fills = display.paths.filter(path => path.fillColor && path.segments.some(s => s.kind === "rect" && x > s.x && x < s.x + s.width && glyph.baselineY > s.y && glyph.baselineY < s.y + s.height));
      assert.equal(fills.length, flag ? 1 : 0, `background at ${i}: ${glyph.unicode}`);
      if (flag) assert.deepEqual(fills[0]!.fillColor, flag === "yellow" ? {r: 1, g: 1, b: 0} : {r: 0, g: 1, b: 1});
    }
    assert.ok(highlightedLines.size > 1, "the highlighted span itself wraps");
  });
}

test("HTML background CSS preserves importance, invalid values and nested resets", () => {
  for (const css of ["background-color:yellow", "background-color:#ff0", "background-color:rgb(255,255,0)", "BACKGROUND-COLOR:yellow !important;background-color:transparent", "background-color:yellow;background-color:invalid"]) {
    const [block] = parseHtmlBlocks(`<p>Before<span style="${css}">Target</span>After</p>`);
    assert.deepEqual(block!.styles?.filter(s => s.highlight).map(s => [block!.text!.slice(s.start, s.end), s.highlight]), [["Target", "ffff00"]]);
  }
});

for (const route of ["command", "async", "sync"] as const) test(`HTML background matches recorded WASM MARKER bounds (${route})`, async () => {
  const pdf = await convert(paragraph('Before <span style="background-color:#ffff00">MARKER</span> After'), route);
  const page = pdf.getPage(0), display = page.evaluateDisplayList();
  assert.equal(display.glyphs.map(g => g.unicode).join(""), "Before MARKER After");
  const rectangles = display.paths.filter(p => p.fillColor?.r === 1 && p.fillColor.g === 1 && p.fillColor.b === 0).flatMap(p => p.segments.filter(s => s.kind === "rect"));
  assert.equal(rectangles.length, 1);
  const rect = rectangles[0]!;
  // Recorded LibreOffice WASM: 95.4,28.4..146.75,42.15 in top-down points.
  assert.ok(Math.abs(rect.x - 95.4) < 0.5);
  assert.ok(Math.abs(rect.x + rect.width - 146.75) < 0.5);
  assert.ok(Math.abs(page.height - rect.y - rect.height - 28.4) < 0.5);
  assert.ok(Math.abs(page.height - rect.y - 42.15) < 0.5);
});

for (const failure of ["input limit", "output limit", "cancel"] as const) test(`highlighted HTML preserves source and previous output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = new TextEncoder().encode(paragraph('Before <span style="background-color:yellow">Target</span> after')), previous = new TextEncoder().encode("previous PDF");
  await writeFuseFile(fs, "/input.html", input); await writeFuseFile(fs, "/input.pdf", previous);
  const reason = new Error("cancel highlighted HTML PDF");
  const command = createSofficeCommand({ limits: failure === "input limit" ? { maxInputBytes: 1 } : failure === "output limit" ? { maxOutputBytes: 1 } : {} });
  await assert.rejects(async () => command.execute({ command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--convert-to", "pdf", "/input.html"]), signal: controller.signal, stdin: toByteSource(""),
    stdout: { async write() { if (failure === "cancel") controller.abort(reason); } }, stderr: { async write() {} } }),
  error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
  assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
});
