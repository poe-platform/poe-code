import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeFileCli} from "./index.js";

// Recorded @matbee/libreoffice-converter@2.7.2, LibreOfficeDev 24.8.8.0.0.
// The reference PNG is 40x20 solid red pixels, independently sized by HTML.
const png = "iVBORw0KGgoAAAANSUhEUgAAACgAAAAUCAIAAABwJOjsAAAAJElEQVR4nO3NMQEAAAgDILV/5xljDxRgMx1XesVisVgsFosLHjCnASdq4S4eAAAAAElFTkSuQmCC";
const picture = (height: number) => `<img width="40" height="${height}" src="data:image/png;base64,${png}">`;
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 0.06, `${actual} != ${expected}`);
async function convert(body: string, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem(), input = new TextEncoder().encode(`<!doctype html><html><head><meta charset="utf-8"></head><body>${body}</body></html>`);
  try {
    await writeFuseFile(fs, "/input.html", input);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"];
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) :
      await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}

for (const route of ["command", "file"] as const) {
  for (const [family, size, gap, pitch] of [["Arial", 12, 25.45, 13.8], ["Courier New", 24, 34.2, 27.2]] as const)
    for (const height of [40, 80]) for (const wrapped of [false, true])
      test(`HTML cell image paragraph spacing: ${family} ${size}pt, ${height}px, wrapped=${wrapped} (${route})`, async () => {
        const image = picture(height), content = wrapped ? `<p>${image}</p>` : image;
        const display = await convert(`<table><tr><td style="font-family:${family};font-size:${size}pt"><p>A<br><br>C</p>${content}<p>B<br><br>D</p></td></tr><tr><td>E</td></tr></table>`, route);
        assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "ACBDE");
        assert.equal(display.images.length, 1);
        const rendered = display.images[0]!;
        assert.deepEqual([rendered.width, rendered.height], [40, 20]);
        assert.deepEqual(rendered.decodedRgba, Uint8Array.from({length: 40 * 20 * 4}, (_, index) => index % 4 === 0 || index % 4 === 3 ? 255 : 0));
        near(rendered.matrix[0], 30);
        near(rendered.matrix[3], height * 0.75);
        const [a, c, b, d, e] = display.glyphs;
        near(a!.baselineY - c!.baselineY, pitch * 2);
        assert.ok(c!.baselineY > rendered.matrix[5] + rendered.matrix[3]);
        near(rendered.matrix[5] - b!.baselineY, gap);
        near(b!.baselineY - d!.baselineY, pitch * 2);
        assert.ok(e!.baselineY < d!.baselineY);
      });

  test(`HTML cell image spacing accumulates once across repeated images (${route})`, async () => {
    const display = await convert(`<table><tr><td style="font-family:Arial;font-size:12pt"><p>A</p>${picture(40)}${picture(80)}<p>B</p><p>${picture(40)}</p><p>C</p></td></tr></table>`, route);
    assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "ABC");
    assert.equal(display.images.length, 3);
    const [first, second, third] = display.images;
    near(first!.matrix[5], second!.matrix[5]);
    near(second!.matrix[4] - first!.matrix[4], 30);
    near(second!.matrix[5] - display.glyphs[1]!.baselineY, 25.45);
    near(third!.matrix[5] - display.glyphs[2]!.baselineY, 25.45);
  });

  for (const shape of ["bare", "paragraph", "wide", "break", "narrow", "space", "unequal"] as const)
    test(`HTML image-only cell keeps inline grouping: ${shape} (${route})`, async () => {
      const pictures = picture(shape === "unequal" ? 20 : 40) + (shape === "break" ? "<br>" : shape === "space" ? " " : "") + picture(40);
      const content = shape === "paragraph" ? `<p>${pictures}</p>` : pictures;
      const width = shape === "wide" ? ' width="300"' : shape === "narrow" ? ' width="60"' : "";
      const display = await convert(`<table border="0" cellpadding="0"${width} style="font-family:Arial;font-size:12pt"><tr><td>${content}</td><td>Z</td></tr></table>`, route);
      assert.equal(display.images.length, 2);
      assert.equal(display.glyphs.map(glyph => glyph.unicode).join("").trim(), "Z");
      const [first, second] = display.images;
      for (const [index, image] of display.images.entries()) {
        assert.deepEqual([image.width, image.height], [40, 20]);
        assert.deepEqual(image.matrix.slice(0, 4), [30, 0, 0, shape === "unequal" && index === 0 ? 15 : 30]);
        assert.deepEqual(image.decodedRgba, Uint8Array.from({length: 40 * 20 * 4}, (_, index) => index % 4 === 0 || index % 4 === 3 ? 255 : 0));
      }
      near(first!.matrix[4], 56.7);
      // Recorded WASM: adjacent pictures share a baseline; BR stacks by 30pt.
      near(792 - first!.matrix[5], 58.35);
      if (shape === "break") {
        near(second!.matrix[4], first!.matrix[4]);
        near(first!.matrix[5] - second!.matrix[5], 30);
      } else {
        near(second!.matrix[5], first!.matrix[5]);
        near(second!.matrix[4] - first!.matrix[4], shape === "space" ? 33.336 : 30);
        if (shape === "bare") near(display.glyphs[0]!.matrix[4] - first!.matrix[4], 61.5);
      }
    });

  for (const [shape, bottom] of [["bare", 0], ["default", 14.15], ["zero", 0], ["eight", 8], ["twenty", 20], ["shorthand", 0]] as const)
    for (const inner of [false, true])
      test(`HTML single-image paragraph lower spacing: ${shape}, inner=${inner} (${route})`, async () => {
        const style = shape === "default" ? "" : shape === "shorthand" ? "margin:0" : `margin-bottom:${bottom}pt`;
        const image = picture(30), content = shape === "bare" ? image : `<p style="${style}">${image}</p>`;
        const display = await convert(`<div style="font-family:Arial;font-size:12pt"><table border="0" cellpadding="0"><tr><td>${content}${inner ? '<p style="margin:0pt">Inner</p>' : ""}</td><td>Z</td></tr></table><p style="margin:0pt">Following</p></div>`, route);
        assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), inner ? "InnerZFollowing" : "ZFollowing");
        assert.equal(display.images.length, 1);
        const rendered = display.images[0]!;
        assert.deepEqual([rendered.width, rendered.height], [40, 20]);
        assert.deepEqual(rendered.matrix.slice(0, 4), [30, 0, 0, 22.5]);
        assert.deepEqual(rendered.decodedRgba, Uint8Array.from({length: 40 * 20 * 4}, (_, index) => index % 4 === 0 || index % 4 === 3 ? 255 : 0));
        near(792 - rendered.matrix[5] - rendered.matrix[3], 28.35);
        // Recorded WASM: final default p gives 76.25pt, bare/zero gives 62.10pt.
        // A following cell paragraph consumes the image gap once, including bare images.
        const gap = inner && shape === "bare" ? 14.15 : bottom;
        near(792 - display.glyphs.find(glyph => glyph.unicode === "F")!.baselineY, 62.1 + gap + (inner ? 13.8 : 0));
        near(792 - display.glyphs.find(glyph => glyph.unicode === "Z")!.baselineY, 43.95 + gap / 2 + (inner ? 6.9 : 0));
        if (inner) near(792 - display.glyphs[0]!.baselineY, 62.1 + gap);
      });

  test(`HTML final image paragraph spacing accumulates per row (${route})`, async () => {
    const display = await convert(`<div style="font-family:Arial;font-size:12pt"><table border="0" cellpadding="0"><tr><td><p>${picture(30)}</p></td></tr><tr><td><p>${picture(30)}</p></td></tr></table><p style="margin:0pt">Following</p></div>`, route);
    assert.equal(display.images.length, 2);
    near(display.images[0]!.matrix[5] - display.images[1]!.matrix[5], 22.5 + 14.15);
    near(792 - display.glyphs[0]!.baselineY, 76.25 + 22.5 + 14.15);
  });

  test(`HTML final image paragraph spacing respects the neighboring cell maximum (${route})`, async () => {
    const displays = [];
    for (const style of ["margin-bottom:0pt", ""]) displays.push(await convert(`<div style="font-family:Arial;font-size:12pt"><table border="0" cellpadding="0"><tr valign="top"><td><p style="${style}">${picture(30)}</p></td><td><p style="margin:0pt">A<br>B<br>C<br>D</p></td></tr></table><p style="margin:0pt">Following</p></div>`, route));
    for (const display of displays) {
      assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "ABCDFollowing");
      near(792 - display.glyphs[4]!.baselineY, 94.8);
    }
    near(displays[0]!.images[0]!.matrix[5], displays[1]!.images[0]!.matrix[5]);
  });

  test(`HTML body image retains its recorded baseline (${route})`, async () => {
    const display = await convert(`<div style="font-family:Arial;font-size:12pt"><p>A</p>${picture(40)}<p>B</p></div>`, route);
    assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "AB");
    near(792 - display.glyphs[0]!.baselineY, 39.6);
    near(792 - display.glyphs[1]!.baselineY, 115.8);
    near(display.images[0]!.matrix[3], 30);
  });
}
