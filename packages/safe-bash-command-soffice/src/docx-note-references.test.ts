import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const routes = ["command", "file", "sync"] as const;
async function convert(input: Uint8Array, route: typeof routes[number]) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", input);
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  const files = new Map([["/input.docx", input]]);
  let stderr = "";
  const streams = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  const result = route === "sync" ? runSofficeCliSync(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...streams}) :
    await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), ...streams});
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
  assert.deepEqual(route === "sync" ? files.get("/input.docx") : await readFuseFile(fs, "/input.docx"), input);
  return PdfDocument.load(route === "sync" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
}
function document(kind: "footnote" | "endnote", size = 12, custom = false) {
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const r = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const reference = (id: number) => `<w:${kind}Reference w:id="${id}"${custom ? ' w:customMarkFollows="1"' : ""}/>`;
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="${w}"><w:body>${Array.from({length: 12}, (_, i) => `<w:p><w:r><w:t xml:space="preserve">Café [1][i] </w:t>${reference(20 - i)}${custom ? "" : "<w:t>after.</w:t>"}</w:r></w:p>`).join("")}${kind === "endnote" ? `<w:p><w:r><w:t>Again</w:t>${reference(20)}${custom ? "" : "<w:t>after.</w:t>"}</w:r></w:p>` : ""}<w:sectPr/></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles xmlns:w="${w}"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:rPr><w:sz w:val="${size * 2}"/><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/></w:rPr></w:style></w:styles>`),
    "word/_rels/document.xml.rels": encode(`<Relationships><Relationship Id="notes" Type="${r}/${kind}s" Target="${kind}s.xml"/></Relationships>`),
    [`word/${kind}s.xml`]: encode(`<w:${kind}s xmlns:w="${w}">${Array.from({length: 12}, (_, i) => `<w:${kind} w:id="${20 - i}"><w:p><w:r><w:${kind}Ref/><w:t>Note ${i + 1} [unchanged].</w:t></w:r></w:p></w:${kind}>`).join("")}</w:${kind}s>`)
  });
}
for (const kind of ["footnote", "endnote"] as const) {
  for (const route of routes) test(`DOCX ${kind} uses recorded WASM body reference metrics (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-note-references/docx-${kind}-plain.docx`, import.meta.url)));
    const pdf = await convert(input, route);
    const body = pdf.getPage(0).evaluateDisplayList().glyphs;
    const glyphs = Array.from({length: pdf.pageCount}, (_, i) => pdf.getPage(i).evaluateDisplayList().glyphs).flat();
    const marker = kind === "footnote" ? "1" : "i";
    const noteText = `${marker}${kind.toUpperCase()} MARKER`;
    assert.equal(glyphs.map(g => g.unicode).join(""), `Before ${marker}after.Second body paragraph.${noteText}`);
    const before = body[0]!, reference = body[7]!, after = body[8]!;
    assert.equal(reference.fontSize, 7);
    assert.ok(Math.abs(reference.baselineY - before.baselineY - 4.75) < 0.001);
    assert.equal(after.fontSize, 12);
    assert.equal(after.baselineY, before.baselineY);
    // Recorded WASM advances are 3.85pt / 1.55pt. Helvetica-compatible widths
    // differ by at most one twip; unrelated page offsets stay outside this check.
    assert.ok(Math.abs(after.matrix[4] - reference.matrix[4] - (kind === "footnote" ? 3.85 : 1.55)) < 0.05);
    assert.ok(Math.abs(before.baselineY - body[14]!.baselineY - 25.85) < 0.001);
    const note = glyphs.slice(-noteText.length);
    assert.equal(note[0]!.fontSize, note[2]!.fontSize);
    assert.equal(note[0]!.baselineY, note[2]!.baselineY);
  });
  for (const route of routes) for (const [size, reduced, rise] of [[12, 7, 4.75], [24, 13.9, 9.45]] as const) {
    test(`DOCX ${kind} numbers multiple references and restores same-run text at ${size}pt (${route})`, async () => {
      const pdf = await convert(document(kind, size), route);
      const glyphs = Array.from({length: pdf.pageCount}, (_, i) => pdf.getPage(i).evaluateDisplayList().glyphs).flat();
      const roman = ["i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x", "xi", "xii"];
      const text = glyphs.map(g => g.unicode).join("");
      for (let i = 0; i < 12; i++) {
        const marker = kind === "footnote" ? String(i + 1) : roman[i]!;
        const start = text.indexOf(`Café [1][i] ${marker}after.`);
        assert.ok(start >= 0, text);
        const before = glyphs[start]!, after = glyphs[start + 12 + marker.length]!;
        for (const reference of glyphs.slice(start + 12, start + 12 + marker.length)) {
          assert.equal(reference.fontSize, reduced);
          assert.ok(Math.abs(reference.baselineY - before.baselineY - rise) < 0.001);
        }
        assert.equal(after.fontSize, size);
        assert.equal(after.baselineY, before.baselineY);
        assert.ok(text.includes(`${marker}Note ${i + 1} [unchanged].`));
      }
      if (kind === "endnote") {
        const repeated = glyphs[text.indexOf("Againiafter.") + 5]!;
        assert.equal(repeated.unicode, "i");
        assert.equal(repeated.fontSize, reduced);
        assert.equal(text.split("Note 1 [unchanged].").length, 2);
      }
    });
  }
  for (const failure of ["missing custom marker", "input limit", "output limit", "cancellation"] as const) test(`DOCX ${kind} preserves source and destination on ${failure}`, async () => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController();
    const input = document(kind, 12, failure === "missing custom marker"), previous = encode("previous PDF");
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const reason = new Error("cancel DOCX note");
    const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
    let stderr = "";
    const execute = async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal, stdin: toByteSource(""),
      stdout: {async write() {if (failure === "cancellation") controller.abort(reason);}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}});
    if (failure === "missing custom marker") {
      assert.equal((await execute()).exitCode, 1);
      assert.ok(stderr.includes(`Unsupported DOCX ${kind} reference`), stderr);
    } else await assert.rejects(async () => execute(), (error: unknown) => failure === "cancellation" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  });
}
