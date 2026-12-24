import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import reference from "./fixtures/pdf-note-margins/wasm.json" with {type: "json"};
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument, decodePdfString, dictGet} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";

// Matbee 2.7.2 / LibreOfficeDev 24.8.8.0.0, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// Both valid fixtures retain a 612x792 page: x'=.75x, y'=.75y+99.
// The recorded margin renderer paints ellipses, highlights and connectors,
// while full comment wording belongs to the independent PDF annotations.
const contents = reference.annotations;
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/pdf-note-margins/${name}`, import.meta.url)));
const paint = (pdf: PdfDocument) => ({...pdf.getPage(0).evaluateDisplayList({hideAnnotations: true}), annotations: []});
for (const route of ["command", "sync"] as const) for (const kind of ["docx", "odt"]) {
  it(`keeps recorded margin paint independent of annotations (${route}, ${kind})`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      for (const name of ["comments", "empty"]) {
        const source = `/${name}.${kind}`, input = fixture(`${name}.${kind}`), files = new Map([[source, input.slice()]]);
        assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputs[`${name}.${kind}` as keyof typeof reference.inputs]);
        await writeFuseFile(fs, source, input);
        const paints = new Map<boolean, ReturnType<typeof paint>>();
        let originalRects: number[][] | undefined;
        for (const margin of [undefined, false, true]) for (const notes of name === "empty" ? [false] : [undefined, false, true]) {
          const options = {ExportBookmarks: true, ...(margin === undefined ? {} : {ExportNotesInMargin: {type: "boolean", value: String(margin)}}), ...(notes === undefined ? {} : {ExportNotes: notes})};
          const args = ["--headless", "--convert-to", `pdf:writer_pdf_Export:${JSON.stringify(options)}`, source];
          let stderr = "";
          const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
            ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
            stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
          assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
          const pdf = PdfDocument.load(route === "sync" ? files.get(`/${name}.pdf`)! : await readFuseFile(fs, `/${name}.pdf`));
          assert.equal(pdf.pageCount, 1);
          const page = pdf.getPage(0);
          assert.deepEqual([page.width, page.height], reference.page);
          const annotations = pdf.cos.resolveArray(dictGet(page.dict, "Annots"));
          assert.deepEqual((annotations?.items ?? []).map(item => {
            const value = dictGet(pdf.cos.resolveDict(item)!, "Contents")!;
            assert.equal(value.kind, "string");
            return value.kind === "string" ? decodePdfString(value) : "";
          }), name === "comments" && notes !== false ? contents : []);
          const rects = (annotations?.items ?? []).map(item => pdf.cos.resolveArray(dictGet(pdf.cos.resolveDict(item)!, "Rect"))!.items.map(value => value.kind === "number" ? value.value : NaN));
          if (margin !== true && rects.length) originalRects ??= rects;
          if (margin === true && originalRects && rects.length) for (const [index, rect] of rects.entries()) for (let coordinate = 0; coordinate < 4; coordinate++)
            assert.ok(Math.abs(rect[coordinate]! - (originalRects[index]![coordinate]! * reference.scale + (coordinate % 2 ? reference.verticalShift : 0))) < .06, "annotations follow scaled page paint");
          const actual = paint(pdf), key = margin === true;
          if (paints.has(key)) assert.deepEqual(actual, paints.get(key), "ExportNotes never changes page paint");
          else paints.set(key, actual);
          if (key) {
            const baseline = paints.get(false)!;
            if (name === "empty") assert.deepEqual(actual, baseline, "no comments means no margin paint or scaling");
            else {
              const glyphs = actual.glyphs.slice(0, baseline.glyphs.length);
              assert.equal(glyphs.map(g => g.unicode).join(""), baseline.glyphs.map(g => g.unicode).join(""));
              for (const [index, glyph] of glyphs.entries()) for (const coordinate of [0, 1, 2, 3])
                assert.ok(Math.abs(glyph.bbox[coordinate]! - (baseline.glyphs[index]!.bbox[coordinate]! * reference.scale + (coordinate % 2 ? reference.verticalShift : 0))) < .06, "recorded scale and centering");
              assert.ok(actual.paths.length > baseline.paths.length, "anchor highlights and connectors are page paint");
              assert.ok(!page.extractText().includes(contents[0]!), "do not invent full printed comments");
            }
          }
          assert.deepEqual(route === "sync" ? files.get(source) : await readFuseFile(fs, source), input);
        }
      }
      assert.equal((await readFuseDirectory(fs, "/")).length, route === "command" ? 4 : 2);
    } finally {await fs.destroy();}
  });
}

for (const failure of ["output limit", "cancellation"] as const) it(`margin export preserves prior output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), input = fixture("comments.docx"), previous = Uint8Array.of(1, 2, 3), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/comments.docx", input); await writeFuseFile(fs, "/comments.pdf", previous);
    if (failure === "cancellation") controller.abort();
    await assert.rejects(async () => createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {}).execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", 'pdf:writer_pdf_Export:{"ExportNotesInMargin":true,"ExportNotes":false}', "/comments.docx"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}}), failure === "cancellation" ? {name: "AbortError"} : {message: "Output byte limit exceeded"});
    assert.deepEqual(await readFuseFile(fs, "/comments.docx"), input); assert.deepEqual(await readFuseFile(fs, "/comments.pdf"), previous);
    assert.equal((await readFuseDirectory(fs, "/")).length, 2);
  } finally {await fs.destroy();}
});
