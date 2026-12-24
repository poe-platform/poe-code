import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument, type PdfDisplayList } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeFileCli } from "./index.js";

async function convert(body: string, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  const source = new TextEncoder().encode(`<!doctype html><html><head><meta charset="utf-8"></head><body>${body}</body></html>`);
  await writeFuseFile(fs, "/input.html", source);
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"];
  const stdout = { async write() {} }, stderr = { async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); } };
  const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) :
    await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
  assert.equal(result.exitCode, 0);
  assert.deepEqual(await readFuseFile(fs, "/input.html"), source);
  const pdf = PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
  assert.equal(pdf.pageCount, 1);
  return pdf.getPage(0).evaluateDisplayList();
}

function assertStrikes(display: PdfDisplayList, runs: readonly (readonly [string, boolean])[], width = 0.6, offset = 3.1) {
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), runs.map(([text]) => text).join(""));
  const flags = runs.flatMap(([text, struck]) => Array.from(text, () => struck));
  for (const [index, glyph] of display.glyphs.entries()) {
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    const strikes = display.paths.filter(path => {
      const [start, end] = path.segments;
      return path.strokeColor && path.segments.length === 2 && start?.kind === "move" && end?.kind === "line" &&
        start.x < middle && end.x > middle && start.y === end.y && start.y > glyph.baselineY && start.y < glyph.baselineY + glyph.fontSize / 2;
    });
    assert.equal(strikes.length, Number(flags[index]), `strike at ${index}: ${glyph.unicode}`);
    for (const path of strikes) {
      const start = path.segments[0]!;
      assert.equal(start.kind, "move");
      if (start.kind !== "move") continue;
      // Recorded LibreOffice WASM geometry, relative to the glyph baseline.
      assert.ok(Math.abs(path.strokeWidth - width) < 0.03, `width ${path.strokeWidth}, expected ${width}`);
      assert.ok(Math.abs(start.y - glyph.baselineY - offset) < 0.03, `offset ${start.y - glyph.baselineY}, expected ${offset}`);
    }
  }
}

{
  for (const [target, struck] of [
    ["Target", false], ["<s>Target</s>", true], ["<strike>Target</strike>", true],
    ['<span style="text-decoration:line-through">Target</span>', true],
    ['<s style="text-decoration:none">Target</s>', false]
  ] as const) {
    for (const container of ["body", "cell"] as const) test(`HTML ${container} PDF retains single strike for ${target} (command)`, async () => {
      const paragraph = `<p style="font-family:Arial;font-size:12pt;margin:0">Before ${target} After</p>`;
      const display = await convert(container === "body" ? paragraph : `<table><tr><td>${paragraph}</td></tr></table>`, "command");
      assertStrikes(display, [["Before ", false], ["Target", struck], [" After", false]]);
      const lines = display.paths.filter(path => path.strokeColor && path.segments.length === 2);
      assert.equal(lines.length, Number(struck));
      if (struck) {
        const [start, end] = lines[0]!.segments;
        assert.ok(start?.kind === "move" && end?.kind === "line");
        const first = display.glyphs[7]!, last = display.glyphs[12]!;
        const paintOffset = container === "body" ? 0.1 : 0;
        assert.ok(Math.abs(start.x - (first.matrix[4] - paintOffset)) < 0.001);
        assert.ok(Math.abs(end.x - (last.matrix[4] - paintOffset) - last.advanceWidth) < 0.001);
      }
      if (container === "cell") {
        const plain = await convert('<table><tr><td><p style="font-family:Arial;font-size:12pt;margin:0">Before Target After</p></td></tr></table>', "command");
        assert.deepEqual(display.paths.filter(path => path.segments.length !== 2), plain.paths);
        for (const [index, glyph] of display.glyphs.entries()) {
          const control = plain.glyphs[index]!;
          assert.equal(glyph.fontSize, control.fontSize);
          assert.equal(glyph.fontName, control.fontName);
          assert.equal(glyph.baselineY, control.baselineY);
          assert.ok(Math.abs(glyph.matrix[4] - control.matrix[4]) < 0.001);
          assert.ok(Math.abs(glyph.advanceWidth - control.advanceWidth) < 0.001);
        }
      }
    });
  }

  for (const [size, width, offset] of [[24, 1.3, 6.3], [36, 1.9, 9.4]] as const) {
    for (const container of ["body", "cell"] as const) {
      for (const target of ["<s>Target</s>", "<strike>Target</strike>", '<span style="text-decoration:line-through">Target</span>']) {
        test(`HTML ${container} strike matches WASM at ${size}pt: ${target} (command)`, async () => {
          const paragraph = `<p style="font-family:Arial;font-size:${size}pt;margin:0">Before ${target} After</p>`;
          const display = await convert(container === "body" ? paragraph : `<table><tr><td>${paragraph}</td></tr></table>`, "command");
          assert.ok(display.glyphs.every(glyph => glyph.fontSize === size));
          assertStrikes(display, [["Before ", false], ["Target", true], [" After", false]], width, offset);
        });
      }
    }
  }

  test(`HTML cell strike survives whitespace, resets, adjacent bold runs and cell boundaries (command)`, async () => {
    const display = await convert('<table style="font-family:Arial;font-size:12pt"><tr><td><b> Before <s> A&amp;B <span>C</span> </s> After </b></td>' +
      '<td style="text-decoration:line-through">Strike<span style="text-decoration:none">Plain<s>Strike</s>Plain</span>Strike</td></tr>' +
      '<tr><td>Regular</td><td><i>Plain<s>Strike</s>Plain</i></td></tr></table>', "command");
    assertStrikes(display, [["Before ", false], ["A&B C ", true], ["After", false], ["Strike", true], ["Plain", false],
      ["Strike", true], ["Plain", false], ["Strike", true], ["RegularPlain", false], ["Strike", true], ["Plain", false]]);
  });

  test(`HTML image-cell paragraphs preserve strike ranges (command)`, async () => {
    const png = "iVBORw0KGgoAAAANSUhEUgAAAFAAAAAoCAIAAADmAupWAAAAV0lEQVR4nO3YwQ0AMAjDQNL9d6ZjRDK+BSKLH9npSGn4dWZ7DKYzmM5gOoPpDKYzmM5gOoPpDKbLTOe5tJvK7rkLG0xnMJ3BdAbTGUxnMJ3BdAbTGUz3AQ05BUysAyVDAAAAAElFTkSuQmCC";
    const display = await convert(`<table style="font-family:Arial;font-size:12pt"><tr><td><p>Before <s>Target</s></p><img width="80" height="40" src="data:image/png;base64,${png}">` +
      '<p><strike>Strike</strike> After</p></td><td>Plain</td></tr></table>', "command");
    assert.equal(display.images.length, 1);
    assertStrikes(display, [["Before ", false], ["TargetStrike", true], [" AfterPlain", false]]);
    const picture = display.images[0]!;
    assert.ok(display.glyphs[0]!.baselineY > picture.matrix[5] + picture.matrix[3]);
    assert.ok(display.glyphs[13]!.baselineY < picture.matrix[5]);
  });
}

for (const failure of ["input limit", "output limit", "cancel"] as const) test(`struck HTML cell preserves source and previous output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = new TextEncoder().encode('<table><tr><td>Before <s>Target</s> After</td></tr></table>');
  const previous = new TextEncoder().encode("previous PDF");
  await writeFuseFile(fs, "/input.html", input); await writeFuseFile(fs, "/input.pdf", previous);
  const reason = new Error("cancel struck HTML cell PDF");
  const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
  await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--convert-to", "pdf", "/input.html"]), signal: controller.signal, stdin: toByteSource(""),
    stdout: {async write() { if (failure === "cancel") controller.abort(reason); }}, stderr: {async write() {}}}),
  error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
  assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
});
