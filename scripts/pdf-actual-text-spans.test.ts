import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { readFile } from "node:fs/promises";
import { PdfDocument, PdfMemoryBudget, cosArray, cosDict, cosName, cosNumber, cosStream, cosString, dictSet } from "../packages/pdf-ast/src/index.js";
import { FsError, type FuseFileSystem } from "@poe-code/safe-fs/contracts";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
// Exercise this producer revision without advancing the consumer's published pin.
const dependency = findPackageJSON("@poe-code/pdf-ast", new URL("../packages/safe-bash-command-pdftotext/src/index.ts", import.meta.url))!;
vi.doMock(join(dirname(dependency), "dist/index.js"), () => import("../packages/pdf-ast/src/index.js"));
const { createPdftotextCommand, extractPdfToTextBytes } = await import("../packages/safe-bash-command-pdftotext/src/index.js");

function pdf(kind: "inline" | "named" | "form" | "empty" | "unicode") {
  const doc = PdfDocument.create(), page = doc.addPage([200, 200]);
  const resources = cosDict({ Font: cosDict({ F: cosDict({ Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("Helvetica") }) }) });
  const label = kind === "empty" ? "" : kind === "unicode" ? "Ω😀" : "ONE";
  dictSet(resources, "Properties", cosDict({ Label: doc.cos.allocateObject(cosDict({ ActualText: cosString(label) })) }));
  dictSet(page.pageDict, "Resources", resources);
  const span = kind === "named" || kind === "unicode" ? "/Span /Label BDC" : `/Span << /ActualText (${label}) >> BDC`;
  // Several glyphs and text-show operators still belong to one replacement.
  const text = "BT /F 12 Tf (A) Tj ET q /Em BMC BT /F 12 Tf 10 0 Td (B) Tj ET EMC Q";
  if (kind === "form") {
    const form = doc.cos.allocateObject(cosStream(new TextEncoder().encode(`${span} ${text} EMC`), { dict: cosDict({
      Type: cosName("XObject"), Subtype: cosName("Form"), BBox: cosArray([0, 0, 100, 20].map(value => cosNumber(value))), Resources: doc.cos.allocateObject(resources),
    }) }));
    dictSet(resources, "XObject", cosDict({ Reused: form }));
    page.setRawContentStream("q 1 0 0 1 20 150 cm /Reused Do Q q 1 0 0 1 20 100 cm /Reused Do Q");
  } else {
    page.setRawContentStream([150, 100].map(y => `q 1 0 0 1 20 ${y} cm ${span} ${text} EMC Q`).join("\n"));
  }
  return { bytes: doc.save(), label };
}

// Recorded Poppler 24.02.0 counts: logical/raw/layout = 2; PDFium = "ONEONE".
// Equal labels in distinct BDC/EMC occurrences must not be deduplicated.
for (const kind of ["inline", "named", "form", "empty", "unicode"] as const) {
  for (const flags of [[], ["-raw"], ["-layout"], ["-bbox"], ["-bbox-layout"], ["-tsv"], ["-raw", "-bbox"]]) {
    test(`retained ActualText occurrences: ${kind}, ${flags.join(" ") || "logical"}`, async () => {
      const { bytes, label } = pdf(kind), fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.pdf", bytes);
      const args = [...flags, "/input.pdf", "-"], chunks: Uint8Array[] = [];
      const result = await createPdftotextCommand().execute({
        command: "pdftotext", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
        stdin: (async function* () {})(), signal: new AbortController().signal,
        stdout: { async write(chunk: Uint8Array) { chunks.push(chunk.slice()); } },
        stderr: { async write(chunk: Uint8Array) { assert.equal(new TextDecoder().decode(chunk), kind === "empty" && flags.includes("-bbox") ? "no word list\n" : ""); } },
      });
      assert.equal(result.exitCode, 0);
      const output = Buffer.concat(chunks).toString();
      if (label) assert.equal(output.split(label).length - 1, 2, output);
      else if (flags.length === 0 || flags.at(-1) === "-raw" || flags.at(-1) === "-layout") assert.equal(output.trim(), "");
      else assert.doesNotMatch(output, />[AB]<|\t[AB]\n/);
      if (kind === "inline" && flags.includes("-bbox")) {
        assert.ok(output.includes('xMin="20.000000" yMin="41.384000" xMax="38.004000" yMax="52.484000">ONE</word>'));
        assert.ok(output.includes('xMin="20.000000" yMin="91.384000" xMax="38.004000" yMax="102.484000">ONE</word>'));
      }
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    });
  }
}

for (const mode of [[], ["-raw"], ["-layout"], ["-bbox"], ["-tsv"]]) {
  test(`materialized ActualText preserves two occurrences: ${mode}`, () => {
    const { bytes } = pdf("inline"), result = extractPdfToTextBytes(bytes, mode);
    assert.equal(result.exitCode, 0);
    assert.equal(result.output.split("ONE").length - 1, 2, result.output);
  });
}

for (const [mode, poppler] of [[[], "ONE\n\nONE\n\n\f"], [["-raw"], "ONE\nONE\n\f"], [["-layout"], "ONE\n\n\n\nONE\n\f"]] as const) {
  test(`matches recorded Poppler and PDFium occurrence counts: ${mode}`, async () => {
    const bytes = await readFile(new URL("../packages/pdf-ast/src/fixtures/actual-text-repeat.pdf", import.meta.url));
    const result = extractPdfToTextBytes(bytes, [...mode]);
    assert.equal(result.exitCode, 0);
    const count = result.output.split("ONE").length - 1;
    assert.equal(count, poppler.split("ONE").length - 1);
    assert.equal(count, "ONEONE".split("ONE").length - 1);
  });
}


const rawBudgetCases = [false, true].flatMap(stdin => [false, true].flatMap(crop => ["", "ABC"].map(text => ({ stdin, crop, text, outcome: "success" }))));
rawBudgetCases.push(...[false, true].flatMap(stdin => ["quota", "cancel", "publish"].map(outcome => ({ stdin, crop: true, text: "ABC", outcome }))));
for (const { stdin, crop, text, outcome } of rawBudgetCases) {
  test(`raw shared budget: stdin=${stdin}, crop=${crop}, text=${text}, outcome=${outcome}`, async () => {
    const doc = PdfDocument.create(), page = doc.addPage([200, 200]);
    if (text) page.drawText(text, { x: 20, y: 100, size: 12 });
    doc.addPage([200, 200]); doc.addPage([200, 200]);
    const input = doc.save(), sentinel = new TextEncoder().encode("KEEP THIS EXACT OUTPUT");
    const fs = createMemoryFuseFileSystem(), memoryBudget = new PdfMemoryBudget(outcome === "quota" ? 128 * 1024 : 8 * 1024 * 1024);
    await writeFuseFile(fs, "/input.pdf", input); await writeFuseFile(fs, "/output.txt", sentinel);
    const controller = new AbortController(), reason = new FsError("EIO"); let handles = 0, injected = false;
    const guarded = new Proxy(fs, { get(target, key) {
      if (key === "open") return async (...args: Parameters<FuseFileSystem["open"]>) => { const file = await target.open(...args); handles++; return file; };
      if (key === "createAnonymous") return async (...args: Parameters<NonNullable<FuseFileSystem["createAnonymous"]>>) => { const file = await target.createAnonymous!(...args); handles++; return file; };
      if (key === "release") return async (...args: Parameters<FuseFileSystem["release"]>) => { await target.release(...args); handles--; };
      if (key === "publish" && (outcome === "cancel" || outcome === "publish")) return async (...args: Parameters<NonNullable<FuseFileSystem["publish"]>>) => {
        const source = args[2];
        args[2] = (async function* () {
          for await (const bytes of source) {
            yield bytes;
            assert.ok(memoryBudget.liveBytes > 0); injected = true;
            if (outcome === "cancel") controller.abort(reason);
            throw reason;
          }
        })();
        return target.publish!(...args);
      };
      const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value;
    } });
    const args = ["-raw", ...(crop ? ["-x", "0", "-y", "0", "-W", "200", "-H", "200"] : []), stdin ? "-" : "/input.pdf", "/output.txt"];
    const context = { command: "pdftotext", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded, memoryBudget,
      stdin: (async function* () { if (stdin) for (let at = 0; at < input.length; at += 37) yield input.subarray(at, at + 37); })(),
      signal: controller.signal, stdout: { async write() { assert.fail("unexpected stdout"); } }, stderr: { async write() {} },
    };
    try {
      const work = createPdftotextCommand().execute(context);
      if (outcome === "quota") await assert.rejects(async () => work, /working-memory byte limit/);
      else if (outcome === "cancel") await assert.rejects(async () => work, error => error === reason);
      else assert.equal((await work).exitCode, outcome === "publish" ? 2 : 0);
      assert.equal(injected, outcome === "cancel" || outcome === "publish");
      // Three empty pages match the recorded native Poppler bytes 0c0c0c.
      const expected = outcome === "success" ? new TextEncoder().encode(text + "\f\f\f") : sentinel;
      assert.deepEqual(await readFuseFile(fs, "/output.txt"), expected);
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), input);
      assert.equal(memoryBudget.liveBytes, 0); assert.equal(handles, 0);
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    } finally { await fs.destroy(); }
  });
}
