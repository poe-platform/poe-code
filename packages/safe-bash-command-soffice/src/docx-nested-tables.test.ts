import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory, mkdirFusePath} from "@poe-code/safe-fs/core";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync} from "./index.js";

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const table = (...rows: string[][]) => `<w:tbl>${rows.map(row => `<w:tr>${row.map(cell => `<w:tc>${cell}</w:tc>`).join("")}</w:tr>`).join("")}</w:tbl>`;
for (const mode of ["command", "sync", "async"])
for (const fixture of ["attached", "surrounding", "deep"]) it(`keeps nested DOCX table blocks and cell boundaries (${fixture}, ${mode})`, async () => {
  const body = p("Before") + table([p("Outer") + table([p("Left"), p("Right")], [p("Lower"), fixture === "deep" ? table([p("Deep"), p("Far")]) : p("Last")]) + p("After"), p("Neighbor")]) + p("End");
  const input = fixture === "attached" ? new Uint8Array(await readFile(new URL("./fixtures/nested-table.docx", import.meta.url)))
    : createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="w"><w:body>${body}</w:body></w:document>`)});
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/input.docx", input);
  let stderr = "";
  const files = new Map([["/input.docx", input]]), args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {TMPDIR: "/scratch"}, fs,
    ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.docx"]), signal: new AbortController().signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
  assert.equal(result.exitCode, 0, stderr);
  const pdf = PdfDocument.load(mode === "command" ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!);
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  const text = glyphs.map(g => g.unicode).join("");
  const at = (word: string) => {
    const index = text.indexOf(word);
    assert.ok(index >= 0, `${word} missing from ${text}`);
    return glyphs[index]!;
  };
  if (fixture === "attached") {
    assert.equal(text, "Nested tableOUTERINNER");
    assert.ok(at("OUTER").baselineY > at("INNER").baselineY);
  } else {
    assert.equal(text, `BeforeOuterLeftRightLower${fixture === "deep" ? "DeepFar" : "Last"}AfterNeighborEnd`);
    assert.ok(at("Before").baselineY > at("Outer").baselineY);
    // Nested blocks keep the legacy 10pt baseline; measured neighboring text uses 9.4pt ascent.
    assert.equal(at("Outer").baselineY, at("Neighbor").baselineY - 0.6);
    assert.ok(at("Outer").baselineY > at("Left").baselineY);
    assert.equal(at("Left").baselineY, at("Right").baselineY);
    assert.ok(at("Left").matrix[4] < at("Right").matrix[4]);
    assert.ok(at("Right").matrix[4] < at("Neighbor").matrix[4]);
    assert.ok(at("Left").baselineY > at("Lower").baselineY);
    assert.ok(at("Lower").baselineY > at("After").baselineY);
    assert.ok(at("After").baselineY > at("End").baselineY);
    if (fixture === "deep") {
      assert.equal(at("Deep").baselineY, at("Far").baselineY);
      assert.ok(at("Deep").matrix[4] < at("Far").matrix[4]);
    }
  }
  assert.deepEqual(mode === "command" ? await readFuseFile(fs, "/input.docx") : files.get("/input.docx"), input);
  assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
});

for (const failure of ["output limit", "cancel"]) it(`keeps nested table output atomic on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = new Uint8Array(await readFile(new URL("./fixtures/nested-table.docx", import.meta.url)));
  const previous = new TextEncoder().encode("previous PDF"), reason = new Error("cancel nested table PDF");
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
  const command = createSofficeCommand({limits: failure === "output limit" ? {maxOutputBytes: 1} : {}});
  await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {},
    fs: {...fs, async publish(...args) { controller.abort(reason); return fs.publish!(...args); }},
    ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}}),
    error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
});
