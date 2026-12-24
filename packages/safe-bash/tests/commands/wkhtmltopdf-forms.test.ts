import assert from "node:assert/strict";
import test from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts/io";
import { createWkhtmltopdfCommand, evalSyncWkhtmltopdf } from "../../src/commands/wkhtmltopdf/index.js";

const html = new TextEncoder().encode('<input name="answer" value="42"><input type="checkbox" name="agree" checked>');
const fields = [
  { name: "answer", type: "text", value: "42" },
  { name: "agree", type: "checkbox", value: true },
];

test("bundled wkhtmltopdf emits editable forms through the command adapter", async () => {
  const fs = createMemoryFuseFileSystem();
  const errors: Uint8Array[] = [];
  const result = await createWkhtmltopdfCommand().execute({
    command: "wkhtmltopdf", env: {}, cwd: "/", fs, signal: new AbortController().signal,
    args: ["--enable-forms", "-", "/forms.pdf"], stdin: toByteSource(html),
    stdout: { async write() { assert.fail("unexpected stdout"); } },
    stderr: { async write(bytes) { errors.push(bytes); } },
  });
  assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
  const original = await readFuseFile(fs, "/forms.pdf");
  assert.deepEqual(PdfDocument.load(original).getFormFields(), fields);
  const unsupported = await createWkhtmltopdfCommand().execute({
    command: "wkhtmltopdf", env: {}, cwd: "/", fs, signal: new AbortController().signal,
    args: ["--no-print-media-type", "-", "/forms.pdf"], stdin: toByteSource(html),
    stdout: { async write() { assert.fail("unexpected stdout"); } },
    stderr: { async write(bytes) { errors.push(bytes); } },
  });
  assert.equal(unsupported.exitCode, 1);
  assert.ok(Buffer.concat(errors).toString().includes("--no-print-media-type"));
  assert.deepEqual(await readFuseFile(fs, "/forms.pdf"), original);
});

test("the synchronous adapter retains interactive form fields", () => {
  let output: Uint8Array | undefined;
  const result = evalSyncWkhtmltopdf(html, ["--enable-forms", "-", "/forms.pdf"], undefined, (path, bytes) => {
    assert.equal(path, "/forms.pdf");
    output = bytes;
    return true;
  });
  assert.equal(result, "");
  assert.ok(output);
  assert.deepEqual(PdfDocument.load(output).getFormFields(), fields);
});
