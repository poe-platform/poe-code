import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {posix} from "node:path";
import {it} from "node:test";
import {PDFDocument, PDFDict, PDFHexString, PDFName, PDFRawStream, PDFString, decodePDFRawStream} from "pdf-lib";
import {createMemoryFuseFileSystem, mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/pdf-view-selection/reference.json" with {type: "json"};
import {RetainedPdf} from "./retained-pdf-storage.js";

function annotations(pdf: PDFDocument) {
  return pdf.getPages().flatMap(page => {
    const entries = page.node.Annots()!;
    return Array.from({length: entries.size()}, (_, index) => {
      const annotation = entries.lookup(index, PDFDict), action = annotation.lookup(PDFName.of("A"), PDFDict);
      return {rect: annotation.lookup(PDFName.of("Rect"))!.toString(),
        tuple: [action.lookup(PDFName.of("S"))!.toString(),
          action.lookupMaybe(PDFName.of("URI"), PDFString, PDFHexString)?.decodeText()
            ?? action.lookupMaybe(PDFName.of("F"), PDFString, PDFHexString)?.decodeText() ?? null,
          action.lookup(PDFName.of("D"))?.toString() ?? null]};
    });
  });
}

for (const name of ["links.docx", "links.odt"] as const)
for (const directory of ["/", "/documents/project/"])
it(`exports recorded PDFViewSelection actions from ${directory}${name}`, async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => {throw new Error("Must not fetch hyperlinks");});
  const input = new Uint8Array(await readFile(new URL(`./fixtures/pdf-view-selection/${name}`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256[name]);
  const fs = createMemoryFuseFileSystem(), source = `${directory}${name}`;
  try {
    await mkdirFusePath(fs, directory, {recursive: true});
    await writeFuseFile(fs, source, input);
    let baseline: PDFDocument | undefined;
    for (const [mode, relativeLinks] of [[undefined, undefined], [0, undefined], [1, undefined], [2, undefined], [1, true], [1, false]] as const) {
      const filter = mode === undefined ? "pdf" : `pdf:writer_pdf_Export:${JSON.stringify({
        PDFViewSelection: {type: "long", value: String(mode)},
        ...(relativeLinks === undefined ? {} : {ExportLinksRelativeFsys: {type: "boolean", value: String(relativeLinks)}})
      })}`;
      let stderr = "";
      const result = await createSofficeCommand().execute({
        command: "soffice", cwd: directory, env: {}, fs, signal: new AbortController().signal,
        ...createCommandArguments(["--headless", "--convert-to", filter, "--outdir", "/output", name]),
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
      });
      assert.equal(result.exitCode, 0, stderr);
      const pdf = await PDFDocument.load(await readFuseFile(fs, "/output/links.pdf"));
      baseline ??= pdf;
      const expected = reference.expectedActions[mode === undefined ? "plain" : `mode${mode}` as "mode0" | "mode1" | "mode2"].map(([action, uri, destination]) => {
        const relative = uri!.startsWith("file:///tmp/input/") ? uri!.slice(18)
          : uri!.startsWith("file:///tmp/shared/") ? `../shared/${uri!.slice(19)}` : uri!;
        const target = new URL(relative, `file://${directory}`);
        return [action, relativeLinks && target.protocol === "file:"
          ? posix.relative(directory, target.pathname) + target.search + target.hash : target.href, destination];
      });
      assert.deepEqual(annotations(pdf).filter(a => a.tuple[0] !== "/GoTo").map(a => a.tuple).sort(),
        expected.sort(), `mode ${mode}, relative links ${relativeLinks}`);
      assert.deepEqual(annotations(pdf).map(a => a.rect), annotations(baseline).map(a => a.rect));
      assert.deepEqual(annotations(pdf).filter(a => a.tuple[0] === "/GoTo"), annotations(baseline).filter(a => a.tuple[0] === "/GoTo"));
      assert.equal(pdf.getPageCount(), baseline.getPageCount());
      assert.deepEqual([pdf.getTitle(), pdf.getAuthor(), pdf.getSubject(), pdf.getKeywords(), pdf.getCreator()],
        [baseline.getTitle(), baseline.getAuthor(), baseline.getSubject(), baseline.getKeywords(), baseline.getCreator()]);
      for (const [index, page] of pdf.getPages().entries()) {
        assert.deepEqual(page.getSize(), baseline.getPage(index).getSize());
        const content = page.node.lookup(PDFName.of("Contents"));
        const control: unknown = baseline.getPage(index).node.lookup(PDFName.of("Contents"));
        assert.ok(content instanceof PDFRawStream && control instanceof PDFRawStream);
        assert.deepEqual(decodePDFRawStream(content).decode(), decodePDFRawStream(control).decode());
      }
      assert.deepEqual(await readFuseFile(fs, source), input);
    }
    assert.equal(fetch.mock.callCount(), 0);
  } finally {await fs.destroy();}
});

for (const mode of [1, 2])
for (const cancel of [false, true]) it(`streams long PDFViewSelection=${mode} targets and fragments (cancel=${cancel})`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), context = {fs, cwd: "/", env: {}, signal: controller.signal};
  const storage = new PagedStorage(context, 1), pdf = new RetainedPdf(storage, context), encoder = new TextEncoder();
  const fragment = "a".repeat(4095) + "éĀ_%20=.-";
  const encoded = "a".repeat(4095) + "E901005F25203D2E-";
  const targets = [
    `file:///documents/${"x".repeat(16380)}.PDF?next=keep.odt`,
    "https://example.test/guide.odt?next=keep.odt",
    "file:///documents/guide.odm"
  ];
  try {
    const spans: {position: number; size: number}[] = [];
    for (const target of targets) {
      const bytes = encoder.encode(`${target}#${fragment}`), position = await storage.append(bytes);
      spans.push({position, size: bytes.length});
      await pdf.link({position, size: bytes.length}, [0, 0, 10, 10]);
    }
    await pdf.finishPage();
    const read = storage.read.bind(storage);
    t.mock.method(storage, "read", async (position: number, size: number) => {
      if (spans.some(span => position >= span.position && position < span.position + span.size)) {
        assert.ok(size <= 4096, "link reads must stay bounded after spilling");
        if (cancel && position > spans[0]!.position + targets[0]!.length) controller.abort();
      }
      return read(position, size);
    });
    const save = () => pdf.save({creator: "test", filterOptions: JSON.stringify({PDFViewSelection: mode, ConvertOOoTargetToPDFTarget: true})});
    if (cancel) await assert.rejects(save, {name: "AbortError"});
    else {
      const output = await save(), chunks: Uint8Array[] = [];
      for await (const chunk of output.read()) chunks.push(chunk);
      const expected = targets.map(target => {
        const converted = target.replace("guide.odt?", "guide.pdf?").replace("guide.odm", "guide.pdf");
        return mode === 1 ? ["/GoToR", converted, `/${encoded}`] : ["/URI", `${converted}#${encoded}`, null];
      });
      assert.deepEqual(annotations(await PDFDocument.load(Buffer.concat(chunks))).map(a => a.tuple), expected);
    }
  } finally {await storage.close(); await fs.destroy();}
});

for (const route of ["file", "bytes"]) it(`accepts raw PDFViewSelection through the ${route} API`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/pdf-view-selection/links.docx", import.meta.url)));
  const fs = createMemoryFuseFileSystem(), files = new Map([["/links.docx", input]]);
  try {
    await writeFuseFile(fs, "/links.docx", input);
    const args = ["--convert-to", 'pdf:writer_pdf_Export:{"PDFViewSelection":1}', "/links.docx"];
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}}) : await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0);
    const pdf = await PDFDocument.load(route === "file" ? await readFuseFile(fs, "/links.pdf") : files.get("/links.pdf")!);
    assert.equal(annotations(pdf).filter(a => a.tuple[0] === "/GoToR").length, 4);
  } finally {await fs.destroy();}
});

for (const mode of ["cancel", "output-limit"]) it(`publishes document-link actions atomically on ${mode}`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/pdf-view-selection/links.odt", import.meta.url)));
  const previous = new TextEncoder().encode("existing PDF"), fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), failure = new Error("cancel link action export");
  try {
    await writeFuseFile(fs, "/links.odt", input);
    await writeFuseFile(fs, "/links.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", 'pdf:writer_pdf_Export:{"PDFViewSelection":1}', "/links.odt"], {
      filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 100} : {},
      inputBudget: {check() {if (mode === "cancel") setTimeout(() => controller.abort(failure), 0);}},
      stdout: {async write() {}}, stderr: {async write() {}}
    }), error => mode === "cancel" ? error === failure : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/links.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/links.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["links.odt", "links.pdf"]);
  } finally {await fs.destroy();}
});
