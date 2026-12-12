import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const run = (properties: string, text = "x") => `<m:r><m:rPr>${properties}</m:rPr><m:t>${text}</m:t></m:r>`;
const archive = (equation: string) => createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
  '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body><w:p>' +
  `<w:r><w:t>Before</w:t></w:r><m:oMath>${equation}</m:oMath><w:r><w:t>After</w:t></w:r></w:p></w:body></w:document>`)});

for (const mode of ["command", "async", "sync"] as const)
for (const style of ["p", "i", "b", "bi"])
it(`accepts math run style metadata without losing text or normal/literal semantics (${mode}, ${style})`, async () => {
  const property = `<m:sty m:val="${style}"/>`;
  const input = archive(run("") + run(property) + run(property + "<m:nor/>", "n") + run("<m:lit/>" + property, "l") + run("", "y"));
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
    assert.equal(pdf.pageCount, 1);
    assert.equal(pdf.extractText("raw").trim().replaceAll(" ", ""), "BeforexxnlyAfter");
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    // The pinned WASM accepts all four styles with the default variable face.
    // Keep the existing nor/lit behavior and ensure it stays local to its run.
    assert.deepEqual(glyphs.slice(6, 11).map(glyph => glyph.fontName),
      ["LiberationSerif-Italic", "LiberationSerif-Italic", "LiberationSerif", "LiberationSerif", "LiberationSerif-Italic"]);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally { await fs.destroy(); }
});

for (const [failure, equation] of [
  ...["", "bold", "P", "1", " p"].map(value => [`invalid value ${JSON.stringify(value)}`, run(`<m:sty m:val="${value}"/>`)]),
  ["missing value", run("<m:sty/>")],
  ["nested style content", run('<m:sty m:val="p"><m:t>lost</m:t></m:sty>')],
  ["style text", run('<m:sty m:val="p">lost</m:sty>')],
  ["unknown property", run('<m:sty m:val="p"/><m:unsupported/>')],
  ["unknown construct", '<m:unsupported>' + run('<m:sty m:val="p"/>') + '</m:unsupported>'],
  ["node limit", run('<m:sty m:val="p"/>'.repeat(256))],
  ["depth limit", '<m:e>'.repeat(17) + run('<m:sty m:val="p"/>') + '</m:e>'.repeat(17)],
  ["text limit", run('<m:sty m:val="p"/>', "x".repeat(4097))],
  ["output limit", run('<m:sty m:val="p"/>')],
  ["cancel publication", run('<m:sty m:val="p"/>')]
]) it(`preserves styled input and previous output on ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (failure === "cancel publication") controller.abort(new Error("cancel styled equation publication"));
    return backing.publish!(...args);
  }};
  const input = archive(equation!), original = input.slice(), previous = Uint8Array.of(1, 2, 3);
  let stderr = "";
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const command = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 8}} : {});
    const convert = async () => command.execute({command: "soffice", cwd: "/", env: {}, fs, signal: controller.signal,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.docx"]), stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    if (failure === "output limit" || failure === "cancel publication") await assert.rejects(convert);
    else {
      assert.equal((await convert()).exitCode, 1);
      assert.ok(stderr.includes("Unsupported DOCX equation"), stderr);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally { await backing.destroy(); }
});
