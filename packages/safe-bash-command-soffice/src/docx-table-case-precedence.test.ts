import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    return PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}
// Recorded from @matbee/libreoffice-converter 2.7.2 (b72a3d584bc28c5111afafcf25def7a24fb5fcb0).
const reference = JSON.parse(await readFile(new URL("./fixtures/docx-table-case-precedence/wasm.json", import.meta.url), "utf8")) as Record<string, [string, number, number, number][]>;
for (const route of ["command", "sync"] as const)
for (const table of ["caps", "smallCaps"])
for (const stronger of ["caps", "smallCaps"])
for (const value of [0, 1])
for (const placement of ["direct", "paragraph", "character"])
it(`replaces table ${table} with ${placement} ${stronger}=${value} (${route})`, async () => {
  const name = `table-case-cross-next-${table}-${stronger}${value}-${placement}`;
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-table-case-precedence/${name}.docx`, import.meta.url)));
  const pdf = await convert(input, route);
  check(pdf, reference[value ? stronger : "plain"]!);
});
for (const route of ["file", "async"] as const)
it(`replaces table caps with direct small caps (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-table-case-precedence/table-case-cross-next-caps-smallCaps1-direct.docx", import.meta.url)));
  const pdf = await convert(input, route);
  check(pdf, reference.smallCaps!);
});

function check(pdf: PdfDocument, expected: [string, number, number, number][]) {
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs.filter(g => g.unicode !== " ");
  assert.equal(glyphs.length, 8 * 7, "all eight table cells");
  assert.equal(glyphs.map(g => g.unicode).join(""), expected.map(g => g[0]).join(""));
  glyphs.forEach((glyph, i) => {
    const [, size, x, y] = expected[i]!;
    assert.ok(Math.abs(glyph.fontSize - size) < 0.001, `glyph ${i} size: ${glyph.fontSize} vs ${size}`);
    assert.ok(Math.abs(glyph.matrix[4] - x) < 0.15, `glyph ${i} x: ${glyph.matrix[4]} vs ${x}`);
    assert.ok(Math.abs(page.height - glyph.baselineY - y) < 0.06, `glyph ${i} baseline`);
  });
}
