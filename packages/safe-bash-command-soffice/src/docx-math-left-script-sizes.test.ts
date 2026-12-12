import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const run = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;

// Recorded Matbee 2.7.2 / LibreOfficeDev 24.8.8.0.0 WASM left sPre
// reductions: a=12, b/1=7.2, c/2=4.3, d/3 and all deeper indices=2.6pt.
// Independently verified through depth 6 for lower, upper, alternating, and
// mixed left/right chains. Stop scaling at base/3; do not clamp to 4pt.
for (const mode of ["command", "async", "sync"])
for (const kind of ["sub", "sup", "alternating", "mixed"])
for (const depth of [1, 2, 3, 4, 6])
for (const wordSize of [24, 48])
// Both renderers cover every case; the byte SDK shares the retained renderer.
if (mode !== "async" || kind === "sub" && depth === 1 && wordSize === 24 ||
    kind === "mixed" && depth === 6 && wordSize === 48)
it(`selects Writer's left-script PDF font sizes (${mode}, ${kind}, depth ${depth}, Word size ${wordSize})`, async () => {
  let equation = run("abcdefg"[depth]!);
  const sizes: Record<string, number> = {a: 12, b: 7.2, c: 4.3, d: 2.6, e: 2.6, f: 2.6, g: 2.6, "1": 7.2, "2": 4.3, "3": 2.6, "4": 2.6, "5": 2.6, "6": 2.6};
  for (let level = depth; level > 0; level--) {
    const lower = kind === "sub" || ["alternating", "mixed"].includes(kind) && level % 2 === 1;
    const sibling = run(String(level));
    if (kind === "mixed" && level % 2 === 0) {
      equation = `<m:sSubSup><m:e>${run("abcdefg"[level - 1]!)}</m:e>` +
        `<m:sub>${lower ? equation : sibling}</m:sub><m:sup>${lower ? sibling : equation}</m:sup></m:sSubSup>`;
      continue;
    }
    equation = `<m:sPre><m:sub>${lower ? equation : sibling}</m:sub>` +
      `<m:sup>${lower ? sibling : equation}</m:sup><m:e>${run("abcdefg"[level - 1]!)}</m:e></m:sPre>`;
  }
  // A separate Word text size must neither change the 12pt math base nor be
  // rounded by math's PDF device selection. Standalone math stays 12pt too.
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body><w:p>' +
    `<w:pPr><w:rPr><w:sz w:val="${wordSize}"/></w:rPr></w:pPr>` +
    `<w:r><w:rPr><w:sz w:val="${wordSize}"/></w:rPr><w:t>P</w:t></w:r>` +
    `<m:oMath>${equation}</m:oMath><m:oMath>${run("z")}</m:oMath></w:p></w:body></w:document>`)});
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  let stderr = "";
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const glyphs = PdfDocument.load(mode === "command" ? await readFuseFile(fs, "/output/input.pdf") : files.get("/output/input.pdf")!)
      .getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs[0]!.unicode, "P");
    assert.equal(glyphs[0]!.fontSize, wordSize / 2);
    assert.equal(glyphs.at(-1)!.unicode, "z");
    assert.equal(glyphs.at(-1)!.fontSize, 12);
    const math = glyphs.slice(1, -1);
    assert.equal(math.length, depth * 2 + 1);
    assert.deepEqual(math.map(glyph => glyph.unicode).sort(),
      [..."abcdefg".slice(0, depth + 1), ..."123456".slice(0, depth)].sort());
    // Remove only transform floating-point noise, never 4.32 → 4.3.
    assert.deepEqual(math.map(glyph => Number(glyph.fontSize.toFixed(9))), math.map(glyph => sizes[glyph.unicode]));
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally { await fs.destroy(); }
});
