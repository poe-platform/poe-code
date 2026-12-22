import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand} from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const prefix = String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Arial;}}{\colortbl;\red0\green0\blue255;}\paperw12240\paperh15840\margl1440\margr1440\f0\fs4 `;

it("keeps RTF underline lookahead bounded across styled spans and a split NBSP", async t => {
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", function(this: PagedStorage, position: number, length: number) {
    assert.ok(length <= 16384); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384); return write.call(this, position, bytes);
  });
  // 128 + 3967 source bytes put the two-byte NBSP across a 4096-byte edge.
  const spans = Array.from({length: 64}, (_, index) => `{\\ulwave\\cf${index % 2} A }`).join("");
  const content = spans + String.raw`{\ulwave ` + "A ".repeat(1983) + String.raw`A\~A\line A A} End`;
  const input = encode(prefix + content + "}"), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.rtf"]), stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write() {}}
    });
    assert.equal(result.exitCode, 0);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    let text = "";
    for (let page = 0; page < pdf.pageCount; page++) text += pdf.getPage(page).evaluateDisplayList().glyphs.map(g => g.unicode).join("");
    assert.equal([...text].filter(character => character === "A").length, 2051);
    assert.ok(text.includes("\u00a0")); assert.ok(text.endsWith("End"));
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
  } finally {await fs.destroy();}
});

for (const failure of ["limit", "cancel"] as const)
it(`keeps RTF origin output atomic on ${failure}`, async () => {
  const input = encode(prefix + String.raw`{\ulwave Before A\~A}\line {\ulw After}` + "}"), previous = encode("previous PDF");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.pdf", previous);
    const publish = fs.publish!.bind(fs);
    if (failure === "cancel") fs.publish = async (...args) => {controller.abort(); return publish(...args);};
    await assert.rejects(async () => createSofficeCommand({limits: failure === "limit" ? {maxOutputBytes: 1} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: controller.signal,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.rtf"]), stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write() {}}
    }), failure === "cancel" ? {name: "AbortError"} : /limit/i);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally {await fs.destroy();}
});
