import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync } from "./index.js";
import { parseHtmlBlocks } from "./html.js";

const fixture = '<!DOCTYPE html><html><body><p style="font-size:36pt">Size marker</p></body></html>';

for (const route of ["command", "async", "sync"] as const) {
  test(`HTML PDF retains point sizes, inheritance and default controls (${route})`, async () => {
    const html = fixture + '<p>Default</p><p style="font-size:36pt">Large <span style="font-size:18.5pt">Small</span> LargeAgain <span style="font-size:broken">Inherited</span></p>' +
      '<p style="font-size:-12pt">Invalid</p><h1>Heading <span style="font-size:36pt">Override</span> Reset</h1>';
    const input = new TextEncoder().encode(html), fs = createMemoryFuseFileSystem(), files = new Map([["/html-size.html", input]]);
    await writeFuseFile(fs, "/html-size.html", input);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/html-size.html"];
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files) :
      await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const pdf = PdfDocument.load(route === "command" ? await readFuseFile(fs, "/output/html-size.pdf") : files.get("/output/html-size.pdf")!);
    const glyphs = Array.from({ length: pdf.pageCount }, (_, page) => pdf.getPage(page).evaluateDisplayList().glyphs).flat().filter(g => g.unicode.trim());
    const expected = [["Size marker", 36], ["Default", 12], ["Large", 36], ["Small", 18.5], ["LargeAgain Inherited", 36],
      ["Invalid", 12], ["Heading", 24], ["Override", 36], ["Reset", 24]] as const;
    assert.deepEqual(glyphs.map(g => [g.unicode, g.fontSize]), expected.flatMap(([text, size]) => Array.from(text).filter(char => char.trim()).map(char => [char, size])));
    assert.deepEqual(await readFuseFile(fs, "/html-size.html"), input);
    assert.deepEqual(files.get("/html-size.html"), input);
  });
}

test("HTML point sizes survive whitespace normalization and CSS declaration precedence", () => {
  const [block] = parseHtmlBlocks('<p style="font-size:36pt">  Large <span style="font-size:18pt!important;font-size:12pt"> Small &amp; <br> Again </span> End </p>');
  assert.equal(block!.text, "Large Small &\nAgain End");
  assert.deepEqual(block!.styles?.map(style => [block!.text!.slice(style.start, style.end), style.size]),
    [["Large ", 36], ["Small &\nAgain ", 18], ["End", 36]]);
  for (const invalid of ["broken", "-1pt", "1e999pt", "12", "12pt 14pt", "12pt!important junk"]) {
    const [inherited, ordinary] = parseHtmlBlocks(`<div style="font-size:36pt"><p style="font-size:${invalid}">Inherited</p></div><p style="font-size:${invalid}">Default</p>`);
    assert.equal(inherited!.styles?.[0]?.size, 36, invalid);
    assert.equal(ordinary!.styles?.[0]?.size, 12, invalid);
  }
  for (const style of ["FONT-SIZE:/* comment */36PT", "font-size:12pt;font-size:36pt", "font-size:36pt;font-size:broken", "font-size:18pt!important;font-size:36pt!important"]) {
    assert.equal(parseHtmlBlocks(`<p style="${style}">Size</p>`)[0]!.styles?.[0]?.size, 36, style);
  }
});

test("HTML 36pt text wraps within the page and reserves enough line height", async () => {
  const fs = createMemoryFuseFileSystem();
  const source = new TextEncoder().encode(`<p style="font-size:36pt">${Array(16).fill("WW").join(" ")}</p><p>After</p>`);
  await writeFuseFile(fs, "/html-size.html", source);
  const result = await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--convert-to", "pdf", "/html-size.html"]), signal: new AbortController().signal,
    stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} } });
  assert.equal(result.exitCode, 0);
  const glyphs = PdfDocument.load(await readFuseFile(fs, "/html-size.pdf")).getPage(0).evaluateDisplayList().glyphs;
  const lines = new Map<number, (typeof glyphs)[number][]>();
  for (const glyph of glyphs) {
    if (!lines.has(glyph.baselineY)) lines.set(glyph.baselineY, []);
    lines.get(glyph.baselineY)!.push(glyph);
  }
  // Ignore the retained wrap separator when comparing visible line text.
  assert.deepEqual([...lines.values()].map(line => line.map(g => g.unicode).join("").trimEnd()),
    [Array(6).fill("WW").join(" "), Array(6).fill("WW").join(" "), Array(4).fill("WW").join(" "), "After"]);
  assert.ok(glyphs.every(g => g.bbox[0] >= 54 && g.bbox[2] <= 558.002), "text fits the content width");
  const baselines = [...lines.keys()];
  assert.ok(baselines[0]! - baselines[1]! >= 36);
  assert.ok(baselines[1]! - baselines[2]! >= 36);
  assert.ok(Math.min(...lines.get(baselines[2]!)!.map(g => g.bbox[1])) > Math.max(...lines.get(baselines[3]!)!.map(g => g.bbox[3])), "following paragraph does not overlap");
});

for (const failure of ["input limit", "output limit", "cancellation"] as const) {
  test(`sized HTML preserves source and existing output on ${failure}`, async () => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController();
    const input = new TextEncoder().encode(fixture), previous = new TextEncoder().encode("previous PDF");
    await writeFuseFile(fs, "/input.html", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const reason = new Error("cancel sized HTML");
    const command = createSofficeCommand({ limits: failure === "input limit" ? { maxInputBytes: 1 } : failure === "output limit" ? { maxOutputBytes: 1 } : {} });
    await assert.rejects(async () => command.execute({ command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.html"]), signal: controller.signal, stdin: toByteSource(""),
      stdout: { async write() { if (failure === "cancellation") controller.abort(reason); } }, stderr: { async write() {} } }),
    error => failure === "cancellation" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  });
}
