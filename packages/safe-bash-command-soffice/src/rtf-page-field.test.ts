import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const field = String.raw`{\field{\*\fldinst PAGE}{\fldrslt 99}}`;
// Recorded LibreOffice WASM 2.7.2 output for this input reads Page: 1, Page: 2.
const fixture = String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0\fswiss Arial;}}\paperw12240\paperh15840\margl1440\margr1440\margt1440\margb1440\f0\fs24 \pard Page: ${field}\par\page Page: ${field}\par}`;

for (const mode of ["sync", "async", "command", "file"] as const) {
  async function convert(source: string) {
    const input = new TextEncoder().encode(source), original = input.slice();
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.rtf"];
    if (mode === "sync" || mode === "async") {
      const files = new Map([["/input.rtf", input]]);
      const result = await (mode === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(files.get("/input.rtf"), original);
      return PdfDocument.load(files.get("/output/input.pdf")!);
    }
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.rtf", input);
      let diagnostic = "";
      const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
      const result = mode === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
          ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
      assert.equal(result.exitCode, 0, diagnostic);
      assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
      return PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
    } finally { await fs.destroy(); }
  }

  for (const [name, source, expected] of [
    ["reference", fixture, ["Page: 1", "Page: 2"]],
    ["literal and unrelated fields", String.raw`{\rtf1 Literal: 99 Page: ${field}\page Literal: 99 Page: ${field} Total: {\field{\*\fldinst NUMPAGES}{\fldrslt 99}}}`, ["Literal: 99 Page: 1", "Literal: 99 Page: 2 Total: 2"]],
    ["logical page start", String.raw`{\rtf1\pgnstart5 Page: ${field}\page Page: ${field}}`, ["Page: 5", "Page: 6"]],
    ["section page start", String.raw`{\rtf1\pgnrestart\pgnstarts7 Page: ${field}\page Page: ${field}}`, ["Page: 7", "Page: 8"]],
    ["empty cached result and adjacent fields", String.raw`{\rtf1{\field{\*\fldinst PAGE}{\fldrslt }}${field}99}`, ["1199"]],
    ["scoped field instruction", String.raw`{\rtf1{\*\unknown ${field}}{\field{\fldinst PAGE}{\fldrslt 99}}{\field{\*\fldinst PAGEREF bookmark \\* roman}{\fldrslt 99}}}`, ["199"]]
  ] as const) it(`evaluates RTF PAGE fields: ${name} (${mode})`, async () => {
    const pdf = await convert(source);
    assert.equal(pdf.pageCount, expected.length);
    for (const [page, text] of expected.entries()) assert.equal(pdf.getPage(page).evaluateDisplayList().glyphs.map(g => g.unicode).join(""), text);
  });

  it(`evaluates PAGE fields in repeating RTF stories (${mode})`, async () => {
    const pdf = await convert(String.raw`{\rtf1{\header Header: ${field}\par}{\footer Footer: ${field}\par}Body\page Body}`);
    assert.equal(pdf.pageCount, 2);
    for (let page = 0; page < 2; page++) {
      const text = pdf.getPage(page).evaluateDisplayList().glyphs.map(g => g.unicode).join("");
      assert.ok(text.includes(`Header: ${page + 1}`), text);
      assert.ok(text.includes(`Footer: ${page + 1}`), text);
    }
  });

  it(`retains PAGE result formatting and field boundaries (${mode})`, async () => {
    const pdf = await convert(String.raw`{\rtf1 Before {\field{\*\fldinst  page \\* MERGEFORMAT }{\fldrslt {\b\fs36 9}9}} after 99}`);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), "Before 1 after 99");
    assert.equal(glyphs[7]!.fontName, "Helvetica-Bold");
    assert.equal(glyphs[7]!.fontSize, 18);
    assert.ok(glyphs.slice(8).every(g => g.fontName === "Helvetica" && g.fontSize === 12));
  });

  it(`preserves cached explicit PAGE formats beside live decimal fields (${mode})`, async () => {
    const instructions = [
      [String.raw`PAGE \\* ROMAN`, "IV"],
      [String.raw`PAGE \\* roman \\* MERGEFORMAT`, "iv"],
      [String.raw`PAGE \\* alphabetic`, "d"],
      [String.raw`PAGE \\* Arabic`, "04"],
      [String.raw`PAGE \\* MERGEFORMAT \\* ROMAN`, "IV"],
      [String.raw`PAGE \\* UNKNOWN`, "cached"],
      ["PAGE".padEnd(128), "long"]
    ];
    const fields = instructions.map(([instruction, cached]) => String.raw`{\field{\*\fldinst ${instruction}}{\fldrslt {\b\fs36 ${cached}}}}`).join(" ");
    const pdf = await convert(String.raw`{\rtf1 Before ${fields} after ${field}\page ${fields} after ${field}}`);
    assert.equal(pdf.pageCount, 2);
    const cached = instructions.map(([, value]) => value).join(" ");
    for (let page = 0; page < 2; page++) {
      const glyphs = pdf.getPage(page).evaluateDisplayList().glyphs;
      const start = page === 0 ? "Before " : "";
      assert.equal(glyphs.map(g => g.unicode).join(""), `${start}${cached} after ${page + 1}`);
      assert.ok(glyphs.slice(start.length, start.length + cached.length).filter(g => g.unicode !== " ").every(g => g.fontName === "Helvetica-Bold" && g.fontSize === 18));
      assert.ok(glyphs.slice(start.length + cached.length).every(g => g.fontName === "Helvetica" && g.fontSize === 12));
    }
  });

  it(`evaluates RTF PAGE fields after automatic pagination (${mode})`, async () => {
    const pdf = await convert(String.raw`{\rtf1\pgnstart5\fs96 ${Array.from({length: 16}, () => String.raw`Page: ${field}\par `).join("")}}`);
    assert.ok(pdf.pageCount > 1);
    for (let page = 0; page < pdf.pageCount; page++) {
      const text = pdf.getPage(page).extractText().trim().split("\n");
      assert.ok(text.length);
      assert.ok(text.every(line => line === `Page: ${page + 5}`), JSON.stringify(text));
    }
  });
}

for (const failure of ["output limit", "cancellation"] as const) it(`preserves RTF PAGE source and prior PDF on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), input = new TextEncoder().encode(fixture), previous = Uint8Array.of(1, 2, 3);
  const controller = new AbortController(), reason = new Error("cancel PAGE conversion");
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(async () => createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.rtf"]),
      signal: controller.signal, stdin: toByteSource(""), stderr: {async write() {}},
      stdout: {async write() { if (failure === "cancellation") controller.abort(reason); }}
    }), failure === "output limit" ? {message: "Output byte limit exceeded"} : reason);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally { await fs.destroy(); }
});

it("isolates RTF logical starts across retained inputs and keeps cached text exports", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/one.rtf", new TextEncoder().encode(String.raw`{\rtf1\pgnstart5 Page: ${field}}`));
    await writeFuseFile(fs, "/two.rtf", new TextEncoder().encode(fixture));
    const io = {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}};
    assert.equal((await runSofficeFileCli(["--convert-to", "pdf", "/one.rtf", "/two.rtf", "/one.rtf"], io)).exitCode, 0);
    assert.equal(PdfDocument.load(await readFuseFile(fs, "/one.pdf")).getPage(0).extractText().trim(), "Page: 5");
    const two = PdfDocument.load(await readFuseFile(fs, "/two.pdf"));
    assert.equal(two.getPage(0).extractText().trim(), "Page: 1");
    assert.equal(two.getPage(1).extractText().trim(), "Page: 2");
    assert.equal((await runSofficeFileCli(["--convert-to", "txt", "/one.rtf"], io)).exitCode, 0);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/one.txt")).trim(), "Page: 99");
  } finally { await fs.destroy(); }
});
