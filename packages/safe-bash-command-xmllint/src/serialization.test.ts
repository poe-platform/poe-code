import assert from "node:assert/strict";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createXmllintCommand, type XmllintCommandsOptions } from "./index.js";

async function run(args: string[], input: string, env: Record<string, string> = {}, options: XmllintCommandsOptions = {}) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/out.xml", new TextEncoder().encode("original"));
  let output = "", errors = "", live = 0;
  const context = {
    ...createCommandArguments(args), command: "xmllint", cwd: "/", env, fs,
    signal: new AbortController().signal, stdin: toByteSource(input),
    memoryBudget: { reserve(bytes: number) { live += bytes; return () => { live -= bytes; }; } },
    stdout: { async write(bytes: Uint8Array) { output += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes: Uint8Array) { errors += new TextDecoder().decode(bytes); } },
  } as CommandContext;
  const result = await createXmllintCommand(options).execute(context);
  assert.equal(live, 0, "memory reservations are retired");
  assert.equal((await readFuseDirectory(fs, "/")).length, 1, "private storage is retired");
  const file = await readFuseFile(fs, "/out.xml");
  await fs.destroy();
  return { ...result, output, errors, file };
}

for (const indent of ["\t", "", "...."]) test(`XMLLINT_INDENT=${JSON.stringify(indent)}`, async () => {
  const result = await run(["--format"], "<r><a/></r>", { XMLLINT_INDENT: indent });
  assert.equal(result.exitCode, 0, result.errors);
  assert.equal(result.output, `<?xml version="1.0"?>\n<r>\n${indent}<a/>\n</r>\n`);
});
for (const [mode, expected] of [
  ["0", '<r><a/></r>\n'], ["1", '<r>\n  <a/>\n</r>\n'],
  ["2", '<r\n  ><a\n  /></r\n>\n'],
] as const) test(`pretty ${mode}`, async () => {
  const result = await run(["--pretty", mode], "<r><a/></r>");
  assert.equal(result.exitCode, 0, result.errors);
  assert.equal(result.output, '<?xml version="1.0"?>\n' + expected);
});
for (const file of [false, true]) test(`pretty 2 processing instructions (${file ? "file" : "stdout"})`, async () => {
  const result = await run(["--pretty", "2", ...(file ? ["-o", "/out.xml"] : [])],
    '<?before value?><r><?empty?><child><?p value?></child></r><?after value?>', { XMLLINT_INDENT: "\t" });
  const expected = '<?xml version="1.0"?>\n<?before\nvalue?>\n<r\n\t><?empty\n\t?><child\n\t\t><?p\n\t\tvalue?></child\n\t></r\n>\n<?after\nvalue?>\n';
  assert.equal(result.exitCode, 0, result.errors);
  assert.equal(result.errors, "");
  assert.equal(result.output, file ? "" : expected);
  assert.equal(new TextDecoder().decode(result.file), file ? expected : "original");
});
test("pretty 2 PI whitespace counts toward the atomic output limit", async () => {
  const result = await run(["--pretty", "2", "-o", "/out.xml"], '<r><?p?></r>', {},
    { limits: { maxOutputBytes: 40 } });
  assert.equal(result.exitCode, 5, result.errors);
  assert.equal(new TextDecoder().decode(result.file), "original");
});
test("nsclean applies before XPath serialization and keeps changed bindings", async () => {
  const input = '<r xmlns:p="urn:p"><a xmlns:p="urn:p"/><b xmlns:p="urn:q"/></r>';
  const result = await run(["--nsclean", "--xpath", "/r"], input);
  assert.equal(result.exitCode, 0, result.errors);
  assert.equal(result.output, '<r xmlns:p="urn:p"><a/><b xmlns:p="urn:q"/></r>\n');
  assert.equal((await run(["--xpath", "/r"], input)).output, input + "\n");
});
test("compressed encoded output is published as gzip", async () => {
  const result = await run(["--compress", "--encode", "UTF-16", "-o", "/out.xml"], '<r>é😀</r>');
  assert.equal(result.exitCode, 0, result.errors);
  assert.equal(result.output, "");
  assert.equal(new TextDecoder("utf-16").decode(gunzipSync(result.file)), '<?xml version="1.0" encoding="UTF-16"?>\n<r>é😀</r>\n');
});
for (const flags of [["--format"], ["--compress"]]) test(`output limit preserves destination (${flags})`, async () => {
  const result = await run([...flags, "-o", "/out.xml"], '<r><a/></r>', { XMLLINT_INDENT: "x".repeat(100) }, { limits: { maxOutputBytes: 30 } });
  assert.equal(result.exitCode, 5, result.errors);
  assert.equal(new TextDecoder().decode(result.file), "original");
});
for (const [encoding, text, bytes] of [
  ["WINDOWS-1252", "€", [0x80]], ["ISO-8859-2", "Ł", [0xa3]],
  ["ISO-8859-15", "€", [0xa4]], ["SHIFT_JIS", "日", [0x93, 0xfa]],
  ["EUC-JP", "日", [0xc6, 0xfc]],
] as const) test(`encode ${encoding}`, async () => {
  const result = await run(["--encode", encoding, "-o", "/out.xml"], `<r>${text}😀</r>`);
  assert.equal(result.exitCode, 0, result.errors);
  assert.deepEqual(result.file, Uint8Array.from([
    ...new TextEncoder().encode(`<?xml version="1.0" encoding="${encoding}"?>\n<r>`),
    ...bytes, ...new TextEncoder().encode('&#128512;</r>\n'),
  ]));
});

test("compressed size is limited independently of uncompressed XML", async () => {
  // The XML is 27 bytes, but its gzip header/trailer make the output larger.
  const result = await run(["--compress", "-o", "/out.xml"], '<r/>', {}, { limits: { maxOutputBytes: 32 } });
  assert.equal(result.exitCode, 5, result.errors);
  assert.equal(new TextDecoder().decode(result.file), "original");
});
for (const flags of [["--pretty"], ["--pretty", "invalid"], ["--encode", "unknown"]]) test(`invalid serialization option ${flags}`, async () => {
  const result = await run(flags, '<r/>');
  assert.equal(result.exitCode, 2);
  assert.equal(result.output, "");
  assert.equal(new TextDecoder().decode(result.file), "original");
});
test("noout suppresses compressed file output", async () => {
  const result = await run(["--compress", "--noout", "-o", "/out.xml"], '<r/>');
  assert.equal(result.exitCode, 0, result.errors);
  assert.equal(result.output, "");
  assert.equal(new TextDecoder().decode(result.file), "original");
});
test("canonicalization ignores indentation and pretty whitespace", async () => {
  const result = await run(["--pretty", "2", "--c14n"], '<r><a/></r>', { XMLLINT_INDENT: "..." });
  assert.equal(result.exitCode, 0, result.errors);
  assert.equal(result.output, '<r><a></a></r>');
});
for (const encoding of ["UTF-32", "UTF-32LE", "UTF-32BE"]) test(`encode ${encoding}`, async () => {
  const result = await run(["--encode", encoding, "-o", "/out.xml"], '<r>😀</r>');
  assert.equal(result.exitCode, 0, result.errors);
  const text = `<?xml version="1.0" encoding="${encoding}"?>\n<r>😀</r>\n`;
  const expected = new Uint8Array(([...text].length + (encoding === "UTF-32" ? 1 : 0)) * 4);
  const view = new DataView(expected.buffer);
  let offset = 0;
  if (encoding === "UTF-32") { view.setUint32(offset, 0xfeff, true); offset += 4; }
  for (const character of text) { view.setUint32(offset, character.codePointAt(0)!, encoding !== "UTF-32BE"); offset += 4; }
  assert.deepEqual(result.file, expected);
});
