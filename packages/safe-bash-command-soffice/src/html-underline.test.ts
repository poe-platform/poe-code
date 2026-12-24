import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument, encodePng } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { parseHtmlBlocks } from "./html.js";

const html = (body: string) => `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><p style="font-family:Arial;font-size:12pt;margin:0">${body}</p></body></html>`;
type Route = "command" | "file" | "async" | "sync";

async function convert(body: string, route: Route) {
  const input = new TextEncoder().encode(html(body)), fs = createMemoryFuseFileSystem();
  const files = new Map([["/input.html", input]]);
  try {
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
    const pdf = PdfDocument.load(route === "command" || route === "file" ? await readFuseFile(fs, "/output/input.pdf") : files.get("/output/input.pdf")!);
    return Array.from({ length: pdf.pageCount }, (_, index) => {
      const page = pdf.getPage(index);
      return page.evaluateDisplayList();
    });
  } finally { await fs.destroy(); }
}

for (const [route, reference] of [["file", "command"], ["async", "sync"]] as const) {
  test(`preserves HTML underlines through the ${route} wrapper`, async () => {
    const body = 'Before <u>Under<span style="text-decoration:none">Plain</span>Restored</u> ' +
      '<a href="https://example.com" style="color:red">Link</a>' +
      '<table><tr><td><span style="text-decoration:underline">Cell</span></td></tr></table>';
    assert.deepEqual(await convert(body, route), await convert(body, reference));
  });
}

for (const route of ["command", "sync"] as const) {
  for (const target of ['<u>Target</u>', '<span style="text-decoration:underline">Target</span>']) {
    test(`HTML retains only the target underline with Writer metrics: ${target} (${route})`, async () => {
      const [plain] = await convert("Before Target after", route), [marked] = await convert(`Before ${target} after`, route);
      assert.equal(plain!.paths.length, 0);
      // Native Writer also shifts run origins when underlining splits a run.
      // Preserve glyph styling, metrics and baselines independently of that shift.
      const metrics = (glyphs: NonNullable<typeof plain>["glyphs"]) => glyphs.map(g => [g.unicode, g.fontName, g.fontSize, g.baselineY, g.color,
        Number(g.advanceWidth.toFixed(6)), Number((g.bbox[2] - g.bbox[0]).toFixed(6)), Number((g.bbox[3] - g.bbox[1]).toFixed(6))]);
      assert.deepEqual(metrics(marked!.glyphs), metrics(plain!.glyphs));
      assert.equal(marked!.paths.length, 1);
      const path = marked!.paths[0]!, [start, end] = path.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      // Recorded LibreOffice WASM 24.8.8 fixture: X95.5–130.1, top-down Y40.90, width0.6.
      assert.ok(Math.abs(start.x - 95.5) < 0.2);
      assert.ok(Math.abs(end.x - 130.1) < 0.2);
      assert.ok(Math.abs(marked!.height - start.y - 40.9) < 0.001);
      assert.equal(start.y, end.y);
      assert.ok(Math.abs(path.strokeWidth - 0.6) < 0.001);
      assert.deepEqual(path.strokeColor, { r: 0, g: 0, b: 0 });
    });
  }

  test(`HTML inherits, resets and restores single underline (${route})`, async () => {
    const [page] = await convert('A<u>B<span>C</span><span style="text-decoration:none">D<u>E</u>F</span>G</u>H' +
      '<span style="text-decoration:underline">I<span style="text-decoration:line-through">J</span>K</span>L' +
      '<u style="text-decoration:none">M</u><span style="text-decoration:line-through">N</span>', route);
    assert.equal(page!.glyphs.map(g => g.unicode).join(""), "ABCDEFGHIJKLMN");
    for (const glyph of page!.glyphs) {
      const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
      const strokes = page!.paths.filter(path => {
        const [start, end] = path.segments;
        return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle && start.y < glyph.baselineY;
      });
      assert.equal(strokes.length, Number("BCEGIJK".includes(glyph.unicode)), glyph.unicode);
    }
  });
}

test("HTML underline boundaries survive normalized whitespace, entities, breaks and list prefixes", () => {
  const [block] = parseHtmlBlocks('<ol><li> Plain <u> A&amp;B <span> C </span><br> D </u> End </li></ol>');
  assert.equal(block!.text, "1. Plain A&B C\nD End");
  assert.deepEqual(block!.styles?.map(style => [block!.text!.slice(style.start, style.end), style.underline ?? 0]),
    [["1. ", 0], ["Plain ", 0], ["A&B C\nD ", 1], ["End", 0]]);
  const [pre] = parseHtmlBlocks('<pre>A<u> B </u>C</pre>');
  assert.deepEqual(pre!.styles?.map(style => [pre!.text!.slice(style.start, style.end), style.underline ?? 0, style.fontFamily]),
    [["A", 0, "Courier"], [" B ", 1, "Courier"], ["C", 0, "Courier"]]);
});

for (const route of ["command", "sync"] as const)
for (const uri of ["", "https://example.com/retained?q=1#target"])
for (const style of ["", "color:red", "text-decoration:none", "color:red;text-decoration:none", "text-decoration:underline"]) {
  test(`HTML hyperlinks retain the Writer default underline and author overrides: href="${uri}" ${style || "default"} (${route})`, async () => {
    const body = (decoration: string) => `Before <a href="${uri}" style="${decoration}">Target</a> After`;
    const [plain] = await convert(body(`${style};text-decoration:none`), route);
    const [page] = await convert(body(style), route);
    assert.deepEqual(page!.glyphs, plain!.glyphs, "underline preserves visible text and glyph placement");
    assert.deepEqual(page!.annotations, plain!.annotations, "underline preserves exact clickable bounds");
    assert.deepEqual(page!.annotations.map(annotation => annotation.uri), uri ? [uri] : [], "empty href must not invent a destination");
    for (const [index, glyph] of page!.glyphs.entries()) {
      const color = index >= 7 && index < 13 ? style.includes("red") ? [255, 0, 0] : [0, 0, 128] : [0, 0, 0];
      assert.deepEqual([glyph.color.r, glyph.color.g, glyph.color.b].map(channel => Math.round(channel * 255)), color);
    }
    assert.equal(page!.glyphs.map(glyph => glyph.unicode).join(""), "Before Target After");
    assert.equal(plain!.paths.length, 0);
    assert.equal(page!.paths.length, Number(!style.includes("none")));
    for (const path of page!.paths) {
      const [start, end] = path.segments;
      assert.equal(path.segments.length, 2);
      assert.ok(start?.kind === "move" && end?.kind === "line");
      const target = page!.glyphs.slice(7, 13), first = target[0]!, last = target.at(-1)!;
      assert.ok(Math.abs(start.x - (first.matrix[4] - 0.1)) < 0.001, "underline retains the logical origin");
      assert.ok(Math.abs(end.x - (last.matrix[4] - 0.1) - last.advanceWidth) < 0.001);
      assert.equal(start.y, end.y);
      // Recorded LibreOffice WASM 24.8.8 Arial 12pt link: 0.6pt stroke,
      // 1.3pt below the baseline (top-down Y40.90 in the supplied control).
      assert.ok(Math.abs(first.baselineY - start.y - 1.3) < 0.001);
      assert.ok(Math.abs(page!.height - start.y - 40.9) < 0.001);
      assert.ok(Math.abs(path.strokeWidth - 0.6) < 0.001);
      assert.deepEqual(path.strokeColor, first.color);
      if (style.includes("red")) assert.deepEqual(path.strokeColor, { r: 1, g: 0, b: 0 });
    }
  });
}

// Recorded LibreOffice WASM 24.8.8 controls: absent href and name-only
// anchors remain plain; a present empty href receives the hyperlink style.
for (const attributes of ["", 'name="bookmark"']) {
  test(`HTML anchors without href remain plain: ${attributes || "no attributes"} (command)`, async () => {
    const [plain] = await convert("Before Target After", "command");
    const [page] = await convert(`Before <a ${attributes}>Target</a> After`, "command");
    assert.deepEqual(page!.glyphs, plain!.glyphs);
    assert.deepEqual(page!.paths, []);
    assert.deepEqual(page!.annotations, []);
  });
}

test("HTML link underline defaults stay scoped and precede inline overrides", () => {
  const [block] = parseHtmlBlocks('<p>A<a href="https://example.com">B<span>C</span><span style="text-decoration:none">D</span>E</a>F' +
    '<a name="bookmark">G</a><a href="">H</a><a href="https://example.com" style="text-decoration:none">I<u>J</u>K</a>L</p>');
  assert.deepEqual(block!.styles?.map(style => [block!.text!.slice(style.start, style.end), style.underline ?? 0]),
    [["A", 0], ["BC", 1], ["D", 0], ["E", 1], ["FG", 0], ["H", 1], ["I", 0], ["J", 1], ["K", 0], ["L", 0]]);
});

test("HTML paragraph underlines inherit and inline declarations retain their precedence", () => {
  const blocks = parseHtmlBlocks('<div style="text-decoration:underline"><p>A<span style="text-decoration:none">B</span>C</p></div><p>D</p>');
  assert.deepEqual(blocks.map(block => block.styles?.map(style => [block.text!.slice(style.start, style.end), style.underline ?? 0])),
    [[["A", 1], ["B", 0], ["C", 1]], [["D", 0]]]);
  for (const style of ["TEXT-DECORATION: /* comment */ UNDERLINE", "text-decoration:none; text-decoration:underline",
    "text-decoration:underline !important; text-decoration:none", "text-decoration:underline line-through",
    "text-decoration:line-through underline"]) {
    const [block] = parseHtmlBlocks(`<p><span style="${style}">A</span>B</p>`);
    assert.deepEqual(block!.styles?.map(run => [block!.text!.slice(run.start, run.end), run.underline ?? 0]), [["A", 1], ["B", 0]], style);
  }
});

test("HTML underlines track wrapped text, spaces, colors and sizes", async () => {
  const pages = await convert(`<span style="text-decoration:underline;color:#f00;font-size:24pt">${Array(30).fill("Target").join(" ")}</span> End`, "command");
  const page = pages[0]!;
  assert.ok(new Set(page.glyphs.map(g => g.baselineY)).size > 1);
  for (const path of page.paths) {
    const [start, end] = path.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    assert.ok(Math.abs(path.strokeWidth - 1.3) < 0.001);
    assert.deepEqual(path.strokeColor, { r: 1, g: 0, b: 0 });
    assert.ok(start.x >= 56.7);
    if (end.x > 583.651) {
      const row = page.glyphs.filter(g => Math.abs(g.baselineY - start.y - 2.6) < 0.001);
      const last = row.at(-1)!;
      const textEnd = last.matrix[4] - 0.1 + last.advanceWidth;
      assert.ok(start.x <= textEnd, "the joined underline includes the wrapped text");
      assert.ok(Math.abs(end.x - textEnd - 24 * 0.277) < 0.001, "only one retained Arial wrap space extends past the text column");
    }
  }
  for (const glyph of page.glyphs) {
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    const strokes = page.paths.filter(path => {
      const [start, end] = path.segments;
      return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle &&
        Math.abs(glyph.baselineY - start.y - 2.6) < 0.001;
    });
    assert.equal(strokes.length, Number(glyph.color.r === 1), `underline at ${glyph.unicode}`);
  }
});

for (const failure of ["input limit", "output limit", "cancel"] as const) {
  test(`underlined HTML preserves source and previous output on ${failure}`, async () => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController();
    try {
      const input = new TextEncoder().encode(html("Before <u>Target</u> after")), previous = new TextEncoder().encode("previous PDF");
      await writeFuseFile(fs, "/input.html", input);
      await writeFuseFile(fs, "/input.pdf", previous);
      const reason = new Error("cancel underlined HTML");
      const command = createSofficeCommand({ limits: failure === "input limit" ? { maxInputBytes: 1 } : failure === "output limit" ? { maxOutputBytes: 1 } : {} });
      await assert.rejects(async () => command.execute({ command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--convert-to", "pdf", "/input.html"]), signal: controller.signal, stdin: toByteSource(""),
        stdout: { async write() { if (failure === "cancel") controller.abort(reason); } }, stderr: { async write() {} } }),
      error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
      assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    } finally { await fs.destroy(); }
  });
}

// Recorded LibreOffice WASM 24.8.8 Arial controls, in PDF points. Writer rounds
// the font-derived underline metrics on its 720 dpi device, rather than scaling
// the 12pt result. The same metrics apply inside cells and in body paragraphs.
for (const [size, width, offset] of [[8, 0.4, 0.9], [12, 0.6, 1.3], [24, 1.3, 2.6], [36, 1.9, 3.9]] as const)
for (const container of ["cell", "body"] as const) for (const route of ["command", "sync"] as const) {
  for (const target of ['<u>Target</u>', '<span style="text-decoration:underline">Target</span>', '<u style="text-decoration:none">Target</u>', 'Target']) {
    test(`HTML ${container} underline matches recorded metrics: ${size} ${target} (${route})`, async () => {
      const paragraph = `<p style="font-family:Arial;font-size:${size}pt;margin:0">Before ${target} After</p>`;
      const [page] = await convert(container === "cell" ? `<table><tr><td>${paragraph}</td></tr></table>` : paragraph, route);
      const lines = page!.paths.filter(path => path.segments.length === 2 && path.segments[0]?.kind === "move" && path.segments[1]?.kind === "line");
      const marked = target.includes("underline") || target === "<u>Target</u>";
      assert.equal(lines.length, Number(marked));
      assert.equal(page!.glyphs.map(glyph => glyph.unicode).join(""), "Before Target After");
      for (const glyph of page!.glyphs) {
        assert.equal(glyph.fontSize, size);
        const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
        const strokes = lines.filter(path => {
          const [start, end] = path.segments;
          return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle;
        });
        const index = page!.glyphs.indexOf(glyph);
        assert.equal(strokes.length, Number(marked && index >= 7 && index < 13), glyph.unicode);
        for (const stroke of strokes) {
          const start = stroke.segments[0]!;
          assert.ok(start.kind === "move");
          assert.ok(Math.abs(stroke.strokeWidth - width) < 0.001, `width ${stroke.strokeWidth}, expected ${width}`);
          assert.ok(Math.abs(glyph.baselineY - start.y - offset) < 0.001, `offset ${glyph.baselineY - start.y}, expected ${offset}`);
        }
      }
    });
  }
}

test("HTML cell underline ranges survive whitespace, resets, images and following cells", async () => {
  const png = Buffer.from(encodePng({width: 1, height: 1, data: new Uint8Array([255, 0, 0, 255])})).toString("base64");
  const body = `<table><tr><td><u> A<span>  B</span><span style="text-decoration:none"> C </span>D</u><img src="data:image/png;base64,${png}"> <u>E</u> F</td><td>G</td></tr><tr><td>H</td></tr></table>`;
  const [block] = parseHtmlBlocks(body, true);
  assert.deepEqual(block!.rows, [["A B C D\ufffc E F", "G"], ["H"]]);
  assert.deepEqual(block!.cellParagraphs![0]![0]!.filter(p => !p.image).map(p =>
    p.styles.filter(s => s.underline).map(s => p.text.slice(s.start, s.end))), [["A B", "D", "E"]]);
  const [page] = await convert(body, "command");
  assert.equal(page!.images.length, 1);
  for (const glyph of page!.glyphs.filter(g => g.unicode !== " ")) {
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    const strokes = page!.paths.filter(path => {
      const [start, end] = path.segments;
      return path.segments.length === 2 && start?.kind === "move" && end?.kind === "line" &&
        start.x < middle && end.x > middle && start.y === end.y &&
        start.y < glyph.baselineY && start.y > glyph.baselineY - glyph.fontSize / 4;
    });
    assert.equal(strokes.length, Number("ABDE".includes(glyph.unicode)), glyph.unicode);
  }
});
