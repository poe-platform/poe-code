import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { toByteSource } from "safe-bash-contracts/io";
import { createWkhtmltopdfCommand, runWkhtmltopdf } from "./index.js";

const items = "<li>ALPHA</li><li>BRAVO</li><li>CHARLIE</li>";
const cases = [
  ["default", `<ol>${items}</ol>`, ["1. ALPHA", "2. BRAVO", "3. CHARLIE"]],
  ["positive start", `<ol start="7">${items}</ol>`, ["7. ALPHA", "8. BRAVO", "9. CHARLIE"]],
  ["zero start", `<ol start="0">${items}</ol>`, ["0. ALPHA", "1. BRAVO", "2. CHARLIE"]],
  ["negative start", `<ol start="-2">${items}</ol>`, ["-2. ALPHA", "-1. BRAVO", "0. CHARLIE"]],
  ["item value", '<ol><li>ALPHA</li><li value="10">BRAVO</li><li>CHARLIE</li></ol>', ["1. ALPHA", "10. BRAVO", "11. CHARLIE"]],
  ["reversed", `<ol reversed>${items}</ol>`, ["3. ALPHA", "2. BRAVO", "1. CHARLIE"]],
  ["reversed start", `<ol reversed start="7">${items}</ol>`, ["7. ALPHA", "6. BRAVO", "5. CHARLIE"]],
  ["nested continuation", '<ol start="4"><li>ALPHA<ol start="8"><li>INNER</li></ol>CONTINUED</li><li>BRAVO</li></ol>', ["4. ALPHA", "8. INNER", "CONTINUED", "5. BRAVO"]],
  ["reversed item value", '<ol reversed="false"><li>ALPHA</li><li value="0">BRAVO</li><li>CHARLIE</li></ol>', ["3. ALPHA", "0. BRAVO", "-1. CHARLIE"]],
  ["reversed direct children", '<ol reversed><!-- comment --><li>ALPHA<ul><li>INNER</li></ul>CONTINUED</li><li>BRAVO</li></ol>', ["2. ALPHA", "• INNER", "CONTINUED", "1. BRAVO"]],
  ["table continuation", '<ol start="4"><li>ALPHA<table><tr><td>CELL</td></tr></table>CONTINUED</li><li>BRAVO</li></ol>', ["4. ALPHA", "CELL", "CONTINUED", "5. BRAVO"]],
  ["integer prefixes", '<ol start=" \t\n\r\f+007tail"><li>ALPHA</li><li value="-02.9">BRAVO</li><li>CHARLIE</li></ol>', ["7. ALPHA", "-2. BRAVO", "-1. CHARLIE"]],
  ["unordered attributes", '<ul start="7" reversed><li value="10">ALPHA</li><li>BRAVO</li></ul>', ["• ALPHA", "• BRAVO"]],
] as const;

for (const invalid of ["", "no", "+", "-", "1e3", "0x10", "\u00a07", "\u000b7"]) {
  // HTML parses a decimal digit prefix; JS numeric syntax and non-ASCII
  // whitespace must not change that rule.
  const start = invalid === "1e3" ? 1 : invalid === "0x10" ? 0 : 3;
  test(`HTML integer fallback: ${JSON.stringify(invalid)}`, async () => {
    const { fs, context } = await fixture(`<ol reversed start="${invalid}"><li>ALPHA</li><li value="${invalid}">BRAVO</li><li>CHARLIE</li></ol>`);
    assert.equal((await runWkhtmltopdf(context)).exitCode, 0);
    const second = invalid === "1e3" ? 1 : invalid === "0x10" ? 0 : start - 1;
    assert.deepEqual(await lines(fs), [`${start}. ALPHA`, `${second}. BRAVO`, `${second - 1}. CHARLIE`]);
  });
}

async function fixture(body: string) {
  const fs = createMemoryFuseFileSystem();
  const input = new TextEncoder().encode(`<!doctype html><html><head><meta charset="utf-8"></head><body>${body}</body></html>`);
  await writeFuseFile(fs, "/input.html", input);
  await writeFuseFile(fs, "/output.pdf", new TextEncoder().encode("KEEP"));
  return { fs, input, context: {
    command: "wkhtmltopdf", env: {}, fs, cwd: "/", signal: new AbortController().signal,
    args: ["-q", "--page-width", "200pt", "--page-height", "220pt", "--margin-top", "8pt", "--margin-right", "8pt", "--margin-bottom", "8pt", "--margin-left", "8pt", "input.html", "output.pdf"],
    stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} },
  } };
}

async function lines(fs: ReturnType<typeof createMemoryFuseFileSystem>) {
  const doc = PdfDocument.load(await readFuseFile(fs, "/output.pdf"));
  return Array.from({ length: doc.pageCount }, (_, index) => doc.getPage(index).extractText())
    .join("\n").split("\n").map(line => line.trim()).filter(Boolean);
}

for (const [name, html, expected] of cases) {
  test(`ordered list counters preserve ${name}`, async () => {
    const { fs, input, context } = await fixture(html);
    assert.equal((await runWkhtmltopdf(context)).exitCode, 0);
    assert.deepEqual(await lines(fs), expected);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
  });
}

test("command registration shares numeric list semantics", async () => {
  const { fs, context } = await fixture('<ol reversed start="7"><li>ALPHA</li><li value="0">BRAVO</li></ol>');
  assert.equal((await createWkhtmltopdfCommand().execute(context)).exitCode, 0);
  assert.deepEqual(await lines(fs), ["7. ALPHA", "0. BRAVO"]);
});

for (const body of [
  '<ol start="9007199254740993"><li>ALPHA</li></ol>',
  '<ol><li value="-9007199254740993">ALPHA</li></ol>',
  '<ol start="9007199254740991"><li>ALPHA</li><li>BRAVO</li></ol>',
  '<ol reversed start="-9007199254740991"><li>ALPHA</li><li>BRAVO</li></ol>',
]) {
  test(`unrepresentable counter preserves input and destination: ${body}`, async () => {
    const { fs, input, context } = await fixture(body);
    const result = await runWkhtmltopdf(context);
    assert.equal(result.exitCode, 1);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output.pdf")), "KEEP");
  });
}
