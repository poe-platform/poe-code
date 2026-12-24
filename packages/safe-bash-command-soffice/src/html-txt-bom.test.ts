import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
// Recorded @matbee/libreoffice-converter 2.7.2 WASM TXT bytes, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Source BOM does not affect output.
const samples = [
  ["ASCII", "Alpha Beta", "\uFEFFAlpha Beta\nAfter\n"],
  ["Unicode", "Café — Ελληνικά 中文 العربية 😀", "\uFEFFCafé — Ελληνικά 中文 العربية 😀\nAfter\n"],
  ["entities", "Fish &amp; Chips &lt;ready&gt; &#x2014; &#233;", "\uFEFFFish & Chips <ready> — é\nAfter\n"]
] as const;

async function convert(body: string, filter: string, sourceBom = false, extension = "html") {
  const input = encode(`${sourceBom ? "\uFEFF" : ""}<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>${body}</body></html>`);
  const fs = createMemoryFuseFileSystem(), path = `/input.${extension}`;
  try {
    await writeFuseFile(fs, path, input);
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", filter, "--outdir", "/output", path]),
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}},
      stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, path), input);
    return await readFuseFile(fs, "/output/input.txt");
  } finally {await fs.destroy();}
}

for (const [name, body, expected] of samples) for (const sourceBom of [false, true]) for (const filter of ["txt", "txt:Text"]) {
  it(`matches recorded HTML TXT bytes (${name}, source BOM=${sourceBom}, ${filter})`, async () => {
    assert.deepEqual(await convert(`<p>${body}</p><p>After</p>`, filter, sourceBom), encode(expected));
  });
}

it("includes the default signature for the HTM alias regardless of case", async () => {
  assert.deepEqual(await convert("<p>Alpha</p>", "txt", false, "HTM"), encode("\uFEFFAlpha\n"));
});

for (const filter of ["txt", "txt:Text"]) it(`does not duplicate an existing HTML TXT signature (${filter})`, async () => {
  assert.deepEqual(await convert("<p>&#xFEFF;Alpha</p>", filter), encode("\uFEFFAlpha\n"));
});

// Option controls protect the separate encoded-text path; no WASM parity claim.
for (const [options, expected] of [
  ["UTF8,CRLF", encode("\uFEFFAlpha\r\n")],
  ["MS_1252,LF", encode("Alpha\n")],
  ["UNICODE,CRLF", new Uint8Array(Buffer.from("\uFEFFAlpha\r\n", "utf16le"))]
] as const) it(`preserves HTML encoded-text options (${options})`, async () => {
  assert.deepEqual(await convert("<p>Alpha</p>", `txt:Text (encoded):${options}`), expected);
});
