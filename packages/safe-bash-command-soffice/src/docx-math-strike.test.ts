import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const archive = (equation: string) => createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
  '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body><w:p>' +
  `<m:oMath>${equation}</m:oMath></w:p></w:body></w:document>`)});
const strike = (text: string, properties = '<m:borderBoxPr><m:strikeH m:val="1"/></m:borderBoxPr>') =>
  `<m:borderBox>${properties}<m:e><m:r><m:t>${text}</m:t></m:r></m:e></m:borderBox>`;
const supplied = new Uint8Array(readFileSync(new URL("./fixtures/math-box-strike.docx", import.meta.url)));

for (const mode of ["command", "sync", "async"] as const)
for (const variant of ["supplied", "wide", "absent", "empty", "0", "false", "off", "true", "on", "default"])
it(`renders math box strike with operand-sized geometry (${mode}, ${variant})`, async () => {
  const text = variant === "wide" ? "123456789" : "12";
  const enabled = ["supplied", "wide", "true", "on", "default"].includes(variant);
  const properties = variant === "absent" ? "" : variant === "empty" ? "<m:borderBoxPr/>" :
    `<m:borderBoxPr><m:strikeH${variant === "default" ? "" : ` m:val="${variant === "wide" ? "1" : variant}"`}/></m:borderBoxPr>`;
  const input = variant === "supplied" ? supplied : archive(strike(text, properties));
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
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
    assert.equal(pdf.extractText("raw").trim(), text);
    const display = pdf.getPage(0).evaluateDisplayList();
    assert.equal(display.paths.length, enabled ? 1 : 0);
    if (enabled) {
      const path = display.paths[0]!;
      const points = path.segments.filter(segment => segment.kind === "move" || segment.kind === "line");
      assert.equal(points.length, 2);
      assert.equal(points[0]!.y, points[1]!.y);
      assert.ok(Math.abs(points[0]!.x - display.glyphs[0]!.bbox[0] - 0.6) < 0.2);
      assert.ok(Math.abs(points[1]!.x - points[0]!.x - (text.length * 6 - 1.2)) < 0.2);
      // Supplied WASM PDF: 10.8pt wide, 0.397pt thick, 3.524pt above baseline.
      assert.ok(Math.abs(points[0]!.y - display.glyphs[0]!.baselineY - 3.524) < 0.2);
      assert.ok(Math.abs(path.strokeWidth - 0.397) < 0.05);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
  } finally { await fs.destroy(); }
});

for (const failure of ["unknown", "missing operand", "duplicate", "invalid", "output limit", "cancel publication"])
it(`keeps math box failures atomic (${failure})`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (failure === "cancel publication") controller.abort(new Error("cancel strike publication"));
    return backing.publish!(...args);
  }};
  const equation = failure === "missing operand" ? "<m:borderBox/>" : strike("12",
    failure === "unknown" ? "<m:borderBoxPr><m:unsupported/></m:borderBoxPr>" :
    failure === "duplicate" ? "<m:borderBoxPr><m:strikeH/><m:strikeH/></m:borderBoxPr>" :
    failure === "invalid" ? '<m:borderBoxPr><m:strikeH m:val="maybe"/></m:borderBoxPr>' : undefined);
  const input = archive(equation), previous = Uint8Array.of(1, 2, 3);
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const command = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 8}} : {});
    const convert = async () => command.execute({command: "soffice", cwd: "/", env: {}, fs, signal: controller.signal,
      ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write() {}}});
    if (failure === "output limit" || failure === "cancel publication") await assert.rejects(convert);
    else assert.equal((await convert()).exitCode, 1);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  } finally { await backing.destroy(); }
});
