import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { build } from "esbuild";

export function verifySafeBashPdfVisibility(consumer) {
  execFileSync(process.execPath, ["--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import { readFileSync } from "node:fs";
    import { Shell } from "@poe-platform/safe-bash";
    import { pdftkCommands } from "@poe-platform/safe-bash/commands/pdftk";
    import { PdfDocument, renderPdfPageToBitmap } from "@poe-platform/safe-bash/pdf-ast";
    import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-platform/safe-fs/core";
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs }).use(pdftkCommands());
    try {
      await writeFuseFile(fs, "/visibility.pdf", new Uint8Array(readFileSync(process.argv[1])));
      const result = await shell.exec("pdftk /visibility.pdf output /result.pdf flatten", { signal: AbortSignal.timeout(20000) });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      const actual = PdfDocument.load(await readFuseFile(fs, "/result.pdf"));
      const expected = PdfDocument.load(new Uint8Array(readFileSync(process.argv[2])));
      assert.deepEqual(actual.getFormFields(), []);
      const options = { dpi: 72, hideAnnotations: false };
      const bitmap = renderPdfPageToBitmap(actual.cos, 0, options);
      const reference = renderPdfPageToBitmap(expected.cos, 0, options);
      assert.equal(bitmap.width, reference.width);
      assert.equal(bitmap.height, reference.height);
      let changedPixels = 0;
      for (let offset = 0; offset < bitmap.data.length; offset += 4) {
        if (bitmap.data.subarray(offset, offset + 4).some((value, channel) => value !== reference.data[offset + channel])) changedPixels++;
      }
      assert.equal(changedPixels, 0, "Flattening must match the recorded native PDFtk output without exposing hidden widgets");
    } finally { await shell.dispose(); await fs.destroy(); }
  `, ...["visibility.pdf", "visibility-native.pdf"].map(name =>
    fileURLToPath(new URL("./fixtures/pdf-flatten/" + name, import.meta.url)))],
  { cwd: consumer, stdio: "inherit", timeout: 60000 });
}

export function verifySafeBashPdfInspection(consumer) {
  execFileSync(process.execPath, ["--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import { readFileSync } from "node:fs";
    import { Shell } from "@poe-platform/safe-bash";
    import { pdfinfoCommands } from "@poe-platform/safe-bash/commands/pdfinfo";
    import { pdftkCommands } from "@poe-platform/safe-bash/commands/pdftk";
    import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-platform/safe-fs/core";
    const bytes = new Uint8Array(readFileSync(process.argv[1]));
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs }).use(pdfinfoCommands()).use(pdftkCommands());
    try {
      await writeFuseFile(fs, "/quartz.pdf", bytes);
      const info = await shell.exec("pdfinfo /quartz.pdf", { signal: AbortSignal.timeout(20000) });
      assert.equal(info.exitCode, 0, info.stderr);
      const metadata = Object.fromEntries(info.stdout.trim().split("\\n").map(line => {
        const colon = line.indexOf(":");
        return [line.slice(0, colon), line.slice(colon + 1).trim()];
      }));
      for (const [key, value] of Object.entries({ Pages: "1", Form: "none", Tagged: "yes", Optimized: "no", "PDF version": "1.3" })) assert.equal(metadata[key], value, key);
      assert.ok(metadata["Page size"].startsWith("611.976 x 791.968 pts"));
      const fields = await shell.exec("pdftk /quartz.pdf dump_data_fields", { signal: AbortSignal.timeout(20000) });
      assert.equal(fields.exitCode, 0, fields.stderr);
      assert.equal(fields.stdout, "");
      assert.equal(fields.stderr, "");
      assert.deepEqual(await readFuseFile(fs, "/quartz.pdf"), bytes);
    } finally { await shell.dispose(); await fs.destroy(); }
  `, fileURLToPath(new URL("../packages/pdf-ast/src/fixtures/quartz-w9.pdf", import.meta.url))],
  { cwd: consumer, stdio: "inherit", timeout: 60000 });
}

export function verifySafeBashPdfPreview(consumer) {
  execFileSync(process.execPath, ["--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import { readFileSync } from "node:fs";
    import { Shell } from "@poe-platform/safe-bash";
    import { pdftoppmCommands } from "@poe-platform/safe-bash/commands/pdftoppm";
    import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-platform/safe-fs/core";
    const base = createMemoryFuseFileSystem(), anonymous = new Set();
    let reads = 0, readBytes = 0, spills = 0;
    const fs = new Proxy(base, { get(owner, key) {
      if (key === "read") return async (...args) => {
        reads++; readBytes += args[3];
        return owner.read(...args);
      };
      if (key === "createAnonymous") return async (...args) => {
        const entry = await owner.createAnonymous(...args);
        anonymous.add(entry.fh); spills++;
        return entry;
      };
      if (key === "release") return async (...args) => {
        await owner.release(...args); anonymous.delete(args[1]);
      };
      const value = Reflect.get(owner, key);
      return typeof value === "function" ? value.bind(owner) : value;
    } });
    const shell = new Shell({ fs, cwd: "/" }).use(pdftoppmCommands());
    try {
      await writeFuseFile(base, "/input.pdf", new Uint8Array(readFileSync(process.argv[1])));
      const result = await shell.exec("pdftoppm -scale-to 256 -png -singlefile input.pdf page", { signal: AbortSignal.timeout(120000) });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      // The recorded PNG matches independent PDFium pixels for this 2048px RGB image.
      assert.deepEqual(await readFuseFile(base, "/page.png"), new Uint8Array(readFileSync(process.argv[2])));
      assert.ok(spills > 0, "Large decoded images must use caller storage");
      assert.equal(anonymous.size, 0, "Preview must release every anonymous backing file");
      console.log(JSON.stringify({ profile: "pdf-preview", reads, readBytes, spills }));
      // A shared cache reads about 30 MB; a four-page override rereads 2.7 GB.
      assert.ok(reads < 4096, "Preview must not reread image pages for each output row");
      assert.ok(readBytes < 48 * 1024 * 1024, "Preview read amplification must stay bounded");
    } finally { await shell.dispose(); await base.destroy(); }
  `, ...["input.pdf", "preview.png"].map(name =>
    fileURLToPath(new URL("./fixtures/pdf-preview/" + name, import.meta.url)))],
  { cwd: consumer, stdio: "inherit", timeout: 130000 });
}

// Run against the installed tarball, with its real exports and sideEffects.
export async function verifySafeBashPdf(consumer) {
  consumer = path.resolve(consumer);
  verifySafeBashPdfVisibility(consumer);
  verifySafeBashPdfInspection(consumer);
  verifySafeBashPdfPreview(consumer);
  // Bidirectional text support predates FUSE (76705d3c21): 16,412 installed
  // bytes, including 12,474 from bidi-js. Keep 2% headroom for this export.
  for (const [name, budget] of [["cosNull", 512], ["formatExtractedPageText", 16741]]) {
    const result = await build({
      absWorkingDir: consumer,
      stdin: { contents: `export { ${name} } from "@poe-platform/safe-bash/pdf-ast";`, resolveDir: consumer },
      bundle: true, minify: true, format: "esm", write: false, metafile: true,
    });
    const code = result.outputFiles[0].text;
    assert.ok(result.outputFiles[0].contents.length < budget, `${name}: exceeds ${budget} bytes`);
    for (const output of Object.values(result.metafile.outputs)) {
      assert.deepEqual(output.imports, [], `${name}: external dependencies`);
      for (const [input, { bytesInOutput }] of Object.entries(output.inputs)) {
        assert.ok(!bytesInOutput || !["/safe-fs/", "/xml-ast/", "/saxes/", "/render/"].some(part => input.includes(part)),
          `${name}: unnecessary dependency ${input}`);
      }
    }
    const api = await import("data:text/javascript;base64," + Buffer.from(code).toString("base64"));
    if (name === "cosNull") {
      assert.deepEqual(api.cosNull(), { kind: "null", span: undefined });
      const span = { start: 3, end: 7 };
      assert.deepEqual(api.cosNull(span), { kind: "null", span });
    } else {
      assert.equal(api.formatExtractedPageText({ blocks: [{ lines: [{ text: "Hello PDF" }] }] }), "Hello PDF");
    }
    console.log(JSON.stringify({ profile: name, bytes: result.outputFiles[0].contents.length }));
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  assert.ok(process.argv[2], "Usage: node scripts/verify-safe-bash-pdf.mjs <installed-consumer-directory>");
  await verifySafeBashPdf(process.argv[2]);
}
