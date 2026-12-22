import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/rtf-endnote-pdf.json" with {type: "json"};

// Exact RTF inputs and compact page text from recorded LibreOffice WASM PDFs.
// The imported endnotes start on a new page; no live reference tool is needed.
for (const route of ["command", "sync", "file", "async"] as const) {
  for (const sample of reference.cases) {
    if ((route === "file" || route === "async") && sample.name !== "endnote-pair") continue;
    it(`renders RTF ${sample.name} PDF notes (${route})`, async () => {
      const input = new TextEncoder().encode(sample.source), original = input.slice();
      assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
      const args = ["--headless", "--convert-to", "pdf", "/input.rtf"];
      let bytes: Uint8Array;
      if (route === "sync" || route === "async") {
        const files = new Map([["/input.rtf", input]]);
        const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.deepEqual(files.get("/input.rtf"), original);
        bytes = files.get("/input.pdf")!;
      } else {
        const fs = createMemoryFuseFileSystem(), scratch = new Set<unknown>();
        const filesystem = {...fs,
          async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {
            const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;
          },
          async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);}
        };
        let diagnostic = "";
        const sinks = {stdout: {async write() {}}, stderr: {async write(value: Uint8Array) {diagnostic += new TextDecoder().decode(value);}}};
        try {
          await writeFuseFile(fs, "/input.rtf", input);
          const result = route === "file" ? await runSofficeFileCli(args, {filesystem, ...sinks})
            : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs: filesystem,
              ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
          assert.equal(result.exitCode, 0, diagnostic);
          assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
          assert.equal(scratch.size, 0);
          assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.rtf"]);
          bytes = await readFuseFile(fs, "/input.pdf");
        } finally {await fs.destroy();}
      }
      const pdf = PdfDocument.load(bytes);
      assert.equal(pdf.pageCount, sample.pages.length, "endnotes belong on a document-end page");
      for (const [index, expected] of sample.pages.entries()) {
        const glyphs = pdf.getPage(index).evaluateDisplayList().glyphs;
        assert.equal(glyphs.map(glyph => glyph.unicode).join(""), expected);
        if (index === 1 && sample.noteLeft !== undefined) {
          assert.ok(Math.abs(glyphs[0]!.matrix[4] - sample.noteLeft) < 0.2, "the endnote page keeps its imported margins");
        }
        if (index === 0 && sample.name !== "none-plain") {
          const marker = glyphs[7]!, body = glyphs[0]!;
          assert.equal(marker.unicode, "i");
          assert.ok(marker.fontSize < body.fontSize, "the reference marker is superscript");
          assert.ok(marker.baselineY > body.baselineY, "the reference marker is raised");
        }
      }
    });
  }
}

for (const failure of ["budget", "cancel"] as const) it(`keeps RTF endnotes and existing PDF intact on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), input = new TextEncoder().encode(reference.cases[3]!.source), previous = Uint8Array.of(1, 2, 3);
  const controller = new AbortController(), reason = new Error("cancel endnote PDF");
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(async () => createSofficeCommand(failure === "budget" ? {limits: {maxOutputBytes: 1}} : {}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.rtf"]),
      signal: controller.signal, stdin: toByteSource(""), stderr: {async write() {}},
      stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}
    }), failure === "budget" ? {message: "Output byte limit exceeded"} : reason);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally {await fs.destroy();}
});

it("keeps document-end notes and numbering separate across retained inputs", async () => {
  const fs = createMemoryFuseFileSystem();
  const pair = reference.cases.find(sample => sample.name === "endnote-pair")!;
  const plain = reference.cases.find(sample => sample.name === "none-plain")!;
  try {
    await writeFuseFile(fs, "/pair.rtf", new TextEncoder().encode(pair.source));
    await writeFuseFile(fs, "/plain.rtf", new TextEncoder().encode(plain.source));
    const result = await runSofficeFileCli(["--convert-to", "pdf", "/pair.rtf", "/plain.rtf", "/pair.rtf"], {
      filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}
    });
    assert.equal(result.exitCode, 0);
    for (const [name, sample] of [["pair", pair], ["plain", plain]] as const) {
      const pdf = PdfDocument.load(await readFuseFile(fs, `/${name}.pdf`));
      assert.equal(pdf.pageCount, sample.pages.length);
      for (const [index, expected] of sample.pages.entries()) {
        assert.equal(pdf.getPage(index).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join(""), expected);
      }
      assert.deepEqual(await readFuseFile(fs, `/${name}.rtf`), new TextEncoder().encode(sample.source));
    }
  } finally {await fs.destroy();}
});

for (const mode of ["sync", "file"] as const) for (const kind of ["mixed", "long"] as const)
it(`keeps ${kind} RTF notes separate and paginates the endnote story (${mode})`, async () => {
  const note = (endnote: boolean, body: string) => String.raw`{\super\chftn{\footnote${endnote ? "\\ftnalt" : ""} \pard\plain\f0\fs24\chftn ${body}}}`;
  const body = kind === "mixed"
    ? `Body ${note(true, "End one.")} ${note(false, "Foot one.")} ${note(true, "End two.")} ${note(false, "Foot two.")}.`
    : `Body ${note(true, Array.from({length: 90}, (_, index) => `Line ${index + 1}.`).join("\\line "))}.`;
  const input = new TextEncoder().encode(String.raw`{\rtf1\ansi{\fonttbl{\f0 Liberation Serif;}}\f0\fs24 ${body}\par}`);
  const args = ["--convert-to", "pdf", "/input.rtf"];
  let bytes: Uint8Array;
  if (mode === "sync") {
    const files = new Map([["/input.rtf", input]]), result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr); bytes = files.get("/input.pdf")!;
  } else {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.rtf", input);
      const result = await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
      assert.equal(result.exitCode, 0); bytes = await readFuseFile(fs, "/input.pdf");
      assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    } finally {await fs.destroy();}
  }
  const pdf = PdfDocument.load(bytes);
  const pages = Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join(""));
  if (kind === "mixed") assert.deepEqual(pages, ["Body i 1 ii 2.1Foot one.2Foot two.", "iEnd one.iiEnd two."]);
  else {
    assert.ok(pdf.pageCount >= 3, "long endnotes flow across pages after the body");
    assert.equal(pages[0], "Body i.");
    assert.equal(pages.slice(1).join(""), "i" + Array.from({length: 90}, (_, index) => `Line ${index + 1}.`).join(""));
  }
});

for (const failure of ["storage", "cancel"] as const)
it(`cleans bounded endnote storage and preserves output on mid-note ${failure}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error(`endnote ${failure}`);
  const input = new TextEncoder().encode(reference.cases[0]!.source), previous = Uint8Array.of(1, 2, 3), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    const value = new TextDecoder().decode(bytes);
    if (value.startsWith('{"kind":"text"') && value.includes("Note body.")) {
      assert.ok(bytes.length <= 16384); reached = true;
      if (failure === "storage") throw reason;
      controller.abort(reason);
    }
    return write.call(this, position, bytes);
  });
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.pdf", previous);
    const pending = createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs: filesystem,
      ...createCommandArguments(["--convert-to", "pdf", "/input.rtf"]), signal: controller.signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}
    });
    if (failure === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes(reason.message));}
    else await assert.rejects(async () => await pending, error => error === reason);
    assert.ok(reached); assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally {await fs.destroy();}
});
