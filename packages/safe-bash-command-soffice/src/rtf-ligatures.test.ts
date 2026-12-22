import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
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

// Recorded actual LibreOffice WASM 24.8.8, Matbee 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. RTF's pre-existing absolute
// X origin and ignored tracking are preservation controls, not parity.
for (const sync of [false, true]) for (const expected of reference)
it(`forms recorded RTF body ligatures (${expected.id}, sync ${sync})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/rtf-ligatures/${expected.id}.rtf`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
  const bytes = await convert(input, expected.id, sync), pdf = PdfDocument.load(bytes);
  assert.equal(pdf.pageCount, expected.pages);
  const baseline = expected.outputs[sync ? "sync" : "command"], glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  if (!expected.target) assert.equal(createHash("sha256").update(bytes).digest("hex"), baseline.sha256, "plain control bytes unchanged");
  assert.deepEqual(glyphs.map(g => g.unicode), expected.glyphs.map(g => g.text));
  const origin = baseline.glyphs[0]!.x;
  let wordStart = 0, baselineWord = 0;
  for (const [index, glyph] of glyphs.entries()) {
    const wanted = expected.glyphs[index]!;
    assert.equal(glyph.fontName.replace("-Regular", ""), wanted.font);
    assert.equal(glyph.fontSize, wanted.size);
    assert.ok(Math.abs(792 - glyph.baselineY - wanted.y) < 0.0001, "recorded baseline");
    let x = expected.target ? wanted.x - expected.glyphs[0]!.x + origin : baseline.glyphs[index]!.x;
    if (expected.mixed) {
      if (glyph.unicode === " ") {wordStart = index + 1; while (baseline.glyphs[baselineWord]?.text !== " ") baselineWord++; baselineWord++; continue;}
      const end = expected.glyphs.findIndex((g, i) => i >= wordStart && g.text === " ");
      const clustered = expected.glyphs.slice(wordStart, end === -1 ? undefined : end).some(g => g.text.length > 1);
      // Tracking geometry predates admission. Compare untracked words with
      // the reference, and tracked words with the source's existing advances.
      x = glyphs[wordStart]!.matrix[4] + (clustered ? wanted.x - expected.glyphs[wordStart]!.x
        : baseline.glyphs[baselineWord + index - wordStart]!.x - baseline.glyphs[baselineWord]!.x);
    }
    assert.ok(Math.abs(glyph.matrix[4] - x) < 0.0001, `glyph ${index} relative X: ${glyph.matrix[4]} != ${x}`);
  }
});

// Pre-admission PDFs retain required shaping and unsupported/plain host paths.
for (const expected of preservation) it(`preserves RTF PDF bytes (${expected.name}, sync ${expected.sync})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/rtf-ligatures/${expected.name}`, import.meta.url)));
  const bytes = await convert(input, expected.name.slice(0, -4), expected.sync);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), expected.sha256);
});
