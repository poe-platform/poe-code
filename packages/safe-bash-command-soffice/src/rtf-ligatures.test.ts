import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument, type PdfDisplayList, type PdfEvaluatedPath} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import originPreservation from "./fixtures/rtf-ligatures/origin-preservation.json" with {type: "json"};
import preservation from "./fixtures/rtf-ligatures/preservation.json" with {type: "json"};
import reference from "./fixtures/rtf-ligatures/reference.json" with {type: "json"};

async function convert(input: Uint8Array, id: string, sync: boolean) {
  const original = input.slice(), fs = createMemoryFuseFileSystem(), path = `/${id}.rtf`, files = new Map([[path, input]]);
  try {
    await writeFuseFile(fs, path, input);
    const args = ["--headless", "--convert-to", "pdf", path];
    let stderr = "";
    const result = sync ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original); assert.deepEqual(await readFuseFile(fs, path), original);
    return sync ? files.get(`/${id}.pdf`)! : await readFuseFile(fs, `/${id}.pdf`);
  } finally {await fs.destroy();}
}

// Compare the complete pristine paint after removing only the qualified body
// translation. Maximum observed inverse-X arithmetic noise: 2.85e-14pt.
// Canonicalize X only; fonts, Y, widths, colors and path counts stay exact.
function paintHash(display: PdfDisplayList, offset: number, story = false) {
  const x = (value: number) => Math.round((value + 1e-10) * 1e9) / 1e9;
  const path = (value: PdfEvaluatedPath, shift: number) => ({...value,
    segments: value.segments.map(segment => Object.fromEntries(Object.entries(segment).map(([key, value]) =>
      [key, (key === "x" || key === "x1" || key === "x2") && typeof value === "number" ? x(value - shift) : value]))),
    ...(value.strokeMatrix ? {strokeMatrix: value.strokeMatrix.map((value, index) => index === 4 ? x(value - shift) : value)} : {})
  });
  const {operations: ignoredOperations, ...paint} = display;
  return createHash("sha256").update(JSON.stringify({...paint,
    glyphs: display.glyphs.map(glyph => {
      const shift = story && glyph.baselineY > 720 ? 0 : offset;
      const {advanceWidth, ...paint} = glyph;
      return {...paint, advanceEnd: x(glyph.matrix[4] + advanceWidth - shift), matrix: glyph.matrix.map((value, index) => index === 4 ? x(value - shift) : value),
        bbox: glyph.bbox.map((value, index) => index === 0 || index === 2 ? x(value - shift) : value),
        ...(glyph.outline ? {outline: path(glyph.outline, shift)} : {})};
    }),
    paths: display.paths.map(value => path(value, value.strokeColor ? offset : 0))
  })).digest("hex");
}

// Recorded actual LibreOffice WASM 24.8.8, Matbee 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Body paint adds the recorded
// 0.1pt device origin; signed tracking now follows the recorded advances.
for (const sync of [false, true]) for (const expected of reference)
it(`forms recorded RTF body ligatures (${expected.id}, sync ${sync})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/rtf-ligatures/${expected.id}.rtf`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
  const bytes = await convert(input, expected.id, sync), pdf = PdfDocument.load(bytes);
  assert.equal(pdf.pageCount, expected.pages);
  const baseline = expected.outputs[sync ? "sync" : "command"], glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  const tracked = expected.id.endsWith("-tracked") || expected.id.startsWith("tracking-");
  if (!expected.target && !tracked) assert.equal(paintHash(pdf.getPage(0).evaluateDisplayList(), 0.1),
    originPreservation[expected.id as keyof typeof originPreservation][sync ? "sync" : "command"], "plain paint unchanged apart from body origin");
  assert.deepEqual(glyphs.map(g => g.unicode), expected.glyphs.map(g => g.text));
  const origin = baseline.glyphs[0]!.x + 0.1;
  for (const [index, glyph] of glyphs.entries()) {
    const wanted = expected.glyphs[index]!;
    assert.equal(glyph.fontName.replace("-Regular", ""), wanted.font);
    assert.equal(glyph.fontSize, wanted.size);
    assert.ok(Math.abs(792 - glyph.baselineY - wanted.y) < 0.0001, "recorded baseline");
    const x = expected.target || tracked ? wanted.x - expected.glyphs[0]!.x + origin : baseline.glyphs[index]!.x + 0.1;
    if (tracked && glyph.unicode === " ") continue;
    assert.ok(Math.abs(glyph.matrix[4] - x) < (tracked ? 0.15 : 0.0001), `glyph ${index} relative X: ${glyph.matrix[4]} != ${x}`);
  }
});

// Spacing controls now affect paint and create real shaping boundaries. Keep
// their authored text; unspaced controls retain their exact page paint independently of metadata.
const spacedText: Record<string, string> = {
  "required.rtf": "لام", "requiredWhole.rtf": "لام", "marks.rtf": "office áafter",
  "plain.rtf": "alpha bravocharlie", "decorated.rtf": "office officeoffice"
};
for (const expected of preservation) it(`preserves RTF PDF paint (${expected.name}, sync ${expected.sync})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/rtf-ligatures/${expected.name}`, import.meta.url)));
  const bytes = await convert(input, expected.name.slice(0, -4), expected.sync);
  if (spacedText[expected.name]) {
    const glyphs = PdfDocument.load(bytes).getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join("").normalize("NFD"), spacedText[expected.name]!.normalize("NFD"));
    if (expected.name === "requiredWhole.rtf") assert.ok(glyphs.some(g => g.unicode === "لا"), "uniform spacing retains required ligatures");
    if (expected.name === "required.rtf") assert.ok(!glyphs.some(g => g.unicode === "لا"), "a real spacing change separates shaping runs");
  } else if (expected.paintSha256) assert.equal(paintHash(PdfDocument.load(bytes).getPage(0).evaluateDisplayList(), 0.1, expected.name === "story.rtf"), expected.paintSha256);
  else assert.deepEqual(PdfDocument.load(bytes).getPages().map(page => createHash("sha256").update(JSON.stringify({width: page.width, height: page.height, display: page.evaluateDisplayList()})).digest("hex")), expected.pagePaintSha256);
});
