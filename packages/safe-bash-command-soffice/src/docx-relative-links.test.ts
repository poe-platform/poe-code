import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PDFDocument, PDFDict, PDFName, PDFString, PDFHexString} from "pdf-lib";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createSofficeCommand, runSofficeCli, runSofficeFileCli} from "./index.js";
import {resolveDocxLink} from "./retained-docx-link.js";

// Recorded Matbee 2.7.2 / LibreOffice WASM 24.8.8 plain PDF export,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Rebase its source
// directory to each virtual input location; the PDF output stays elsewhere.
for (const directory of ["/", "/documents/project/", "/documents/Project #1%/"])
it(`resolves recorded DOCX PDF external links from ${directory}`, async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => {throw new Error("Must not fetch link targets");});
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-relative-links/links.docx", import.meta.url)));
  const fs = createMemoryFuseFileSystem(), source = `${directory}links.docx`;
  try {
    if (directory !== "/") {
      await mkdirFusePath(fs, "/documents");
      await mkdirFusePath(fs, directory.slice(0, -1));
    }
    await writeFuseFile(fs, source, input);
    const execute = async (path: string, cwd: string) => {
      let stderr = "";
      const result = await createSofficeCommand().execute({
        command: "soffice", cwd, env: {}, fs, signal: new AbortController().signal,
        ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", path]),
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
      });
      assert.equal(result.exitCode, 0, stderr);
      return readFuseFile(fs, "/output/links.pdf");
    };
    const output = await execute(source, "/");
    const pdf = await PDFDocument.load(output), annotations = pdf.getPage(0).node.Annots()!;
    const uris = Array.from({length: annotations.size()}, (_, index) => {
      const action = annotations.lookup(index, PDFDict).lookup(PDFName.of("A"), PDFDict);
      if (action.get(PDFName.of("S")) === PDFName.of("GoTo")) return undefined;
      assert.equal(action.get(PDFName.of("S")), PDFName.of("URI"));
      return action.lookup(PDFName.of("URI"), PDFString, PDFHexString).decodeText();
    });
    const base = `file://${directory.split("/").map(encodeURIComponent).join("/")}`;
    assert.equal(uris.filter(uri => uri === undefined).length, 1, "internal bookmark stays internal");
    assert.deepEqual(uris.filter(uri => uri !== undefined).sort(), [
      `${base}manual.odt`, `${base}guides/Guide%20One.odt#intro`,
      directory === "/" ? "file:///shared/appendix.docx#section-1" : "file:///documents/shared/appendix.docx#section-1",
      "file:///documents/reference.odt#overview", "https://example.test/docs/reference.odt#overview",
      `${base}reports/report.pdf#page=2`
    ].sort());
    const display = PdfDocument.load(output);
    assert.equal(display.pageCount, 1);
    assert.equal(display.extractText().split("\n").filter(Boolean).join("\n"),
      "Sibling manual\nNested manual\nShared appendix\nAbsolute reference\nWeb reference\nReport page\nInternal summary\nSummary target");
    assert.deepEqual(await readFuseFile(fs, source), input);
    const relative = await execute("links.docx", directory);
    assert.deepEqual(relative, output, "relative CLI paths use cwd, independently of outdir");
    if (directory === "/documents/project/") {
      const files = new Map([[source, input]]);
      const result = await runSofficeCli(["--convert-to", "pdf", "--outdir", "/output", source], files);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(files.get("/output/links.pdf"), output, "byte API retains the source base");
      assert.deepEqual(files.get(source), input);
    }
    assert.equal(fetch.mock.callCount(), 0);
  } finally {await fs.destroy();}
});

it("normalizes relative path segments with bounded reads and preserves absolute URI bytes", async t => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}), encoder = new TextEncoder();
  const read = storage.read.bind(storage);
  t.mock.method(storage, "read", async (position: number, size: number) => {
    assert.ok(size <= 16384, `unbounded target read: ${size}`);
    return read(position, size);
  });
  const long = "é".repeat(17000);
  const pairs = [
    ["./guides/../manual.odt#intro", "file:///documents/project/manual.odt#intro"],
    ["../../../manual.odt", "file:///manual.odt"],
    ["guides/%2e%2e/manual.odt?version=1#intro", "file:///documents/project/manual.odt?version=1#intro"],
    ["/shared/Guide%20One.odt#intro", "file:///shared/Guide%20One.odt#intro"],
    ["//server/share/manual.odt", "file://server/share/manual.odt"],
    [`guides/${long}/../Guide One.odt#intro`, "file:///documents/project/guides/Guide%20One.odt#intro"],
    [`guides/${long}.odt#intro`, `file:///documents/project/guides/${encodeURIComponent(long)}.odt#intro`],
    ["file:///shared/../Guide%20One.odt#intro", "file:///shared/../Guide%20One.odt#intro"],
    ["https://EXAMPLE.org:443/é?q=1&b=2#intro", "https://EXAMPLE.org:443/é?q=1&b=2#intro"],
    ["mailto:reader@example.org", "mailto:reader@example.org"],
    ["#Summary", "#Summary"]
  ] as const;
  try {
    for (const [uri, expected] of pairs) {
      const bytes = encoder.encode(uri), target = {position: await storage.append(bytes), size: bytes.length};
      const resolved = await resolveDocxLink(storage, target, "/documents/project/links.docx", signal);
      const chunks: Uint8Array[] = [];
      for (let at = 0; at < resolved.size; at += 16384)
        chunks.push(new Uint8Array(await storage.read(resolved.position + at, Math.min(16384, resolved.size - at))));
      assert.equal(Buffer.concat(chunks).toString(), expected);
    }
  } finally {await storage.close(); await fs.destroy();}
});

for (const mode of ["cancel", "output-limit"])
it(`preserves the existing PDF and source on relative-link ${mode}`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-relative-links/links.docx", import.meta.url)));
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const previous = new TextEncoder().encode("existing PDF"), failure = new Error("cancel link export");
  try {
    await writeFuseFile(fs, "/links.docx", input);
    await writeFuseFile(fs, "/links.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/links.docx"], {
      filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 100} : {},
      inputBudget: {check() {if (mode === "cancel") setTimeout(() => controller.abort(failure), 0);}},
      stdout: {async write() {}}, stderr: {async write() {}}
    }), error => mode === "cancel" ? error === failure : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/links.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/links.pdf"), previous);
  } finally {await fs.destroy();}
});
