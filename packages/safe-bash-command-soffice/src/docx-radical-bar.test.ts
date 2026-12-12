import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const run = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;
const fraction = `<m:f><m:num>${run("1")}</m:num><m:den>${run("2")}</m:den></m:f>`;

for (const mode of ["command", "async", "sync"] as const)
for (const degree of ["square", "cube"] as const)
for (const sample of ["supplied", "tall", "script", "nested"] as const)
it(`uses font-sized horizontal radical rules (${mode}, ${degree}, ${sample})`, async () => {
  const root = `<m:rad><m:radPr><m:degHide m:val="${degree === "square" ? 1 : 0}"/></m:radPr><m:deg>${degree === "cube" ? run("3") : ""}</m:deg><m:e>${sample === "tall" ? fraction : run("8")}</m:e></m:rad>`;
  const nested = `<m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/><m:e>${root}</m:e></m:rad>`;
  const equation = sample === "nested" ? nested : sample === "script" ? `<m:sSup><m:e>${run("x")}</m:e><m:sup>${root}</m:sup></m:sSup>` : root;
  const input = sample === "supplied" ? new Uint8Array(readFileSync(new URL(
    `./fixtures/math-radical-bar/math-${degree === "square" ? "root-only" : "cube-root"}.docx`, import.meta.url)))
    : createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body><w:p>' +
      `<m:oMath>${equation}</m:oMath></w:p></w:body></w:document>`)});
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
    const pdf = PdfDocument.load(mode === "command" ? await readFuseFile(fs, "/output/input.pdf") : files.get("/output/input.pdf")!);
    const paths = pdf.getPage(0).evaluateDisplayList().paths;
    assert.equal(paths.length, sample === "tall" || sample === "nested" ? 2 : 1);
    const bar = paths.at(-1)!;
    // Supplied LibreOffice WASM PDFs paint a 0.400pt filled rule at 12pt.
    // Script roots use 7.8pt; taller operands must not thicken the rule.
    assert.ok(Math.abs(bar.strokeWidth - (sample === "script" ? 0.26 : 0.4)) < 0.001,
      `horizontal radical thickness: ${bar.strokeWidth}`);
    const points = bar.segments.filter(segment => segment.kind === "move" || segment.kind === "line");
    assert.equal(points.length, 2);
    assert.equal(points[0]!.y, points[1]!.y);
    for (const path of paths.slice(0, -1)) assert.ok(Math.abs(path.strokeWidth - (sample === "nested" ? 0.4 : 0.6)) < 0.001, "nested bars retain their font-sized thickness");
    assert.equal(Array.from(pdf.extractText("raw")).filter(character => character.trim()).join(""), (sample === "script" ? "x" : sample === "nested" ? "√" : "") + (degree === "cube" ? "3" : "") + "√" +
      (sample === "tall" ? "12" : sample === "supplied" && degree === "square" ? "9" : "8"));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
  } finally { await fs.destroy(); }
});
