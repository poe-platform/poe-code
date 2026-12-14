import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PdfDocument, dictGet } from "@poe-code/pdf-ast";
import { mkdirFusePath, readFuseDirectory, readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createRustWasmBash } from "./index.js";

const input = readFileSync(new URL("../tests/fixtures/qpdf-json-primary.json", import.meta.url));
const binary = readFileSync(new URL("../tests/fixtures/qpdf-json-primary.pdf", import.meta.url));
const update = Buffer.from(JSON.stringify({ objects: {
  "obj:1 0 R": { value: { "/Type": "/Catalog", "/Pages": "2 0 R", "/Lang": "u:en-US" } },
  "obj:2 0 R": { value: { "/Type": "/Pages", "/Count": 2, "/Kids": ["5 0 R", "7 0 R"] } },
  "obj:3 0 R": { value: { "/Title": "u:Imported primary" } },
  "obj:7 0 R": { value: { "/Type": "/Page", "/Parent": "2 0 R", "/MediaBox": [0, 0, 300, 400], "/Contents": "4 0 R", "/Resources": { "/Font": { "/F1": "6 0 R" } } } },
} }));

for (const [args, widths, updated] of [
  ["--json-input in.json", [200]],
  ["--json-input in.json --pages . 1,1 --", [200, 200]],
  ["in.pdf --pages . 1,1 --", [200, 200]],
  ["--json-input in.json --update-from-json=update.json --pages . 2,1,2 --", [300, 200, 300], true],
  ["in.pdf --update-from-json=update.json --pages . 2,1,2 --", [300, 200, 300], true],
  ["--json-input in.json --update-from-json=update.json --pages in.json 2,1 --", [300, 200], true],
  ["--json-input in.json --update-from-json=update.json --pages . 2 in.pdf 1 . 1 --", [300, 200, 200], true],
  ["--json-input in.json --update-from-json=update.json --collate --pages . 2,1 in.pdf 1,1 --", [300, 200, 200, 200], true],
  ["--json-input bad --pages . 1 --", []],
  ["--json-input in.json --pages . 1 bad 1 --", []],
]) test(`qpdf selects imported primary pages through direct WASM: ${args}`, async () => {
  const files = { "/in.json": input, "/in.pdf": binary, "/update.json": update, "/bad": Buffer.from("broken"), "/out.pdf": Buffer.from("KEEP") };
  const bash = await createRustWasmBash({ forceNative: true, cwd: "/", env: { TMPDIR: "/scratch" }, files });
  try {
    assert.equal(bash._companion, null);
    await mkdirFusePath(bash.fs, "/scratch");
    const namespace = await readFuseDirectory(bash.fs, "/");
    const result = await bash.exec(`qpdf ${args} out.pdf`);
    assert.equal(result.exitCode, widths.length ? 0 : 2, result.stderr);
    assert.equal(result.stdout, "");
    for (const [name, bytes] of Object.entries(files)) if (name !== "/out.pdf") assert.deepEqual(await readFuseFile(bash.fs, name), new Uint8Array(bytes));
    assert.deepEqual(await readFuseDirectory(bash.fs, "/"), namespace);
    assert.deepEqual(await readFuseDirectory(bash.fs, "/scratch"), []);
    const bytes = await readFuseFile(bash.fs, "/out.pdf");
    if (!widths.length) { assert.equal(Buffer.from(bytes).toString(), "KEEP"); return; }
    assert.equal(result.stderr, "");
    const output = PdfDocument.load(bytes);
    assert.deepEqual(Array.from({ length: output.pageCount }, (_, i) => output.getPage(i).getSize().width), widths);
    for (let i = 0; i < output.pageCount; i++) {
      assert.equal(output.getPage(i).extractText().trim(), "Round trip");
      assert.deepEqual(output.getPage(i).getRawContentStream(), PdfDocument.load(binary).getPage(0).getRawContentStream());
    }
    if (updated) {
      assert.equal(output.getMetadata().title, "Imported primary");
      const language = dictGet(output.cos.resolveDict(output.cos.rootRef), "Lang");
      assert.ok(language?.kind === "string");
      assert.equal(new TextDecoder().decode(language.bytes), "en-US");
    }
  } finally { await bash.dispose(); }
});

for (const limit of ["maxInputBytes", "maxOutputBytes"]) test(`qpdf JSON selection retains prior output at ${limit}`, async () => {
  const bash = await createRustWasmBash({ forceNative: true, cwd: "/", files: { "/in.json": input, "/out.pdf": "KEEP" } });
  try {
    const execution = bash.exec("qpdf --json-input in.json --pages . 1,1 -- out.pdf", { limits: { [limit]: 100 } });
    if (limit === "maxInputBytes") await assert.rejects(execution, { name: "ShellLimitError", limit });
    else {
      const result = await execution;
      assert.equal(result.exitCode, 2, result.stderr);
      assert.match(result.stderr, /limit/);
    }
    assert.equal(Buffer.from(await readFuseFile(bash.fs, "/out.pdf")).toString(), "KEEP");
    assert.deepEqual(await readFuseFile(bash.fs, "/in.json"), new Uint8Array(input));
  } finally { await bash.dispose(); }
});

test("PDF input caps stop compound execution and preserve files at every boundary", async () => {
  for (const [command, bytes] of [
    ["qpdf --json-input in --pages . 1,1 -- out.pdf", input],
    ["qpdf in --pages . 1,1 -- out.pdf", binary],
    ["pdftk in cat 1 1 output out.pdf", binary],
  ]) {
    for (const maxInputBytes of [0, 1, 100, bytes.length - 1, bytes.length, bytes.length + 100]) {
      const bash = await createRustWasmBash({ forceNative: true, cwd: "/", files: { "/in": bytes, "/out.pdf": "KEEP" } });
      try {
        const namespace = await readFuseDirectory(bash.fs, "/");
        const execution = bash.exec(`${command}; printf AFTER > /marker`, { limits: { maxInputBytes } });
        if (maxInputBytes < bytes.length) {
          await assert.rejects(execution, { name: "ShellLimitError", limit: "maxInputBytes" });
          assert.equal(Buffer.from(await readFuseFile(bash.fs, "/out.pdf")).toString(), "KEEP");
          assert.deepEqual(await readFuseDirectory(bash.fs, "/"), namespace);
        } else {
          const result = await execution;
          assert.equal(result.exitCode, 0, result.stderr);
          assert.equal(result.stderr, "");
          assert.equal(Buffer.from(await readFuseFile(bash.fs, "/marker")).toString(), "AFTER");
          const output = PdfDocument.load(await readFuseFile(bash.fs, "/out.pdf"));
          assert.equal(output.pageCount, 2);
          for (let i = 0; i < output.pageCount; i++) assert.equal(output.getPage(i).extractText().trim(), "Round trip");
        }
        assert.deepEqual(await readFuseFile(bash.fs, "/in"), new Uint8Array(bytes));
      } finally { await bash.dispose(); }
    }
  }
});
