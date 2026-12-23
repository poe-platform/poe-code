import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { RetainedRtfText } from "./retained-rtf.js";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand } from "./index.js";

async function convert(body: string, font = "Arial") {
  const fs = createMemoryFuseFileSystem();
  const input = new TextEncoder().encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 ${font};}}\paperw12240\paperh15840\margl1440\margr1440\f0\fs24 ${body}}`);
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.rtf"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }}
    });
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs;
  } finally { await fs.destroy(); }
}

// Adjacent glyph origins recorded from LibreOffice WASM 24.8.8, converter 2.7.2.
const references = [
  ["Arial", [6,6.672,3.996,6.672,6.672,3.324,2.676,7.104,7.116,7.116,6.432,7.992,8.664,3.324,8.664,8.664,8.664,8.664,8.664],
    [7.32,6.672,3.996,6.672,6.672,3.324,3.324,7.992,7.992,7.992,7.32,7.992,8.664,3.324,8.664,8.664,8.664,8.664,8.664]],
  ["Times New Roman", [6.492,5.316,3.78,6,5.316,3.324,2.328,7.128,7.116,7.332,6.372,8.664,7.992,3,8.664,8.664,8.664,8.664,8.664],
    [7.32,5.316,3.996,6,5.316,3.324,3,8.664,8.664,8.664,7.32,8.664,7.992,3,8.664,8.664,8.664,8.664,8.664]]
] as const;
for (const [font, enabled, disabled] of references) for (const control of ["", String.raw`\kerning0`, String.raw`\kerning1`, String.raw`\kerning48`]) {
  it(`matches RTF pair advances for ${font} ${control || "default"}`, async () => {
    const glyphs = await convert(`${control}${control ? " " : ""}Target AVATAR HHHHHH`, font);
    assert.equal(glyphs.map(g => g.unicode).join(""), "Target AVATAR HHHHHH");
    const expected = control === String.raw`\kerning0` ? disabled : enabled;
    expected.forEach((delta, i) => assert.ok(Math.abs(glyphs[i + 1]!.matrix[4] - glyphs[i]!.matrix[4] - delta) < 0.025, `pair ${i}: ${glyphs[i + 1]!.matrix[4] - glyphs[i]!.matrix[4]} vs ${delta}`));
  });
}
it("restores scoped kerning and resets it with plain", async () => {
  const glyphs = await convert(String.raw`Ta{\kerning0 Ta{\kerning48 Ta}Ta}Ta\kerning0 Ta\plain Ta`);
  const deltas = glyphs.flatMap((g, i) => g.unicode === "T" ? [glyphs[i + 1]!.matrix[4] - g.matrix[4]] : []);
  [6, 7.32, 6, 7.32, 6, 7.32, 6].forEach((expected, i) => assert.ok(Math.abs(deltas[i]! - expected) < 0.025));
});
for (const enabled of [true, false]) it(`measures RTF wrapping with kerning ${enabled}`, async () => {
  const glyphs = await convert(String.raw`\li720\fi360${enabled ? "" : String.raw`\kerning0`} ${Array(28).fill("Alpha").join(" ")}`);
  const lines = new Map<number, string>();
  for (const g of glyphs) lines.set(g.baselineY, (lines.get(g.baselineY) ?? "") + g.unicode);
  assert.deepEqual([...lines.values()].map(line => line.trimEnd().split(" ").length), enabled ? [12, 13, 3] : [12, 12, 4]);
});

for (const alignment of [String.raw`\qr`, String.raw`\qc`]) it(`aligns using the painted kerning advances (${alignment})`, async () => {
  const glyphs = await convert(`${alignment} Target AVATAR HHHHHH`);
  const left = glyphs[0]!.matrix[4], right = glyphs.at(-1)!.matrix[4] + 8.664;
  // Body alignment rounds layout widths and origins to twips; painted
  // advances can differ by less than 0.08pt from the alignment boundary.
  assert.ok(Math.abs(alignment === String.raw`\qr` ? right - 540 : (left + right) / 2 - 306) < 0.08);
});

it("restores kerning after nested group state spills from the bounded cache", async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  try {
    const source = new TextEncoder().encode(String.raw`{\rtf1 Ta${"{".repeat(260)}\kerning0 Ta${"}".repeat(260)}Ta}`);
    const position = await storage.append(source), text = new RetainedRtfText(storage, signal);
    const snapshot = await text.retain(position, source.length, true);
    const runs = [];
    for await (const style of text.styles(snapshot, 0)) runs.push(style.autoKerning);
    assert.deepEqual(runs, [true, false, true]);
    assert.deepEqual(new Uint8Array(await storage.read(position, source.length)), source);
  } finally { await storage.close(); await fs.destroy(); }
});
