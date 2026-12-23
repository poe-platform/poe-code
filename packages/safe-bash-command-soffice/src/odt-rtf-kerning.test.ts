import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { tokenizeRtf } from "safe-bash-command-unrtf";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";
import recorded from "./fixtures/odt-rtf-kerning/recorded.json" with { type: "json" };

async function convert(input: Uint8Array, route: "command" | "file" = "command") {
  const fs = createMemoryFuseFileSystem(), original = input.slice();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const args = ["--headless", "--convert-to", "rtf", "--outdir", "/output", "/input.odt"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    return new TextDecoder().decode(await readFuseFile(fs, "/output/input.rtf"));
  } finally {await fs.destroy();}
}

async function runs(rtf: string) {
  let kerning: number | null = null, body = false;
  const stack: (number | null)[] = [], result: [string, number | null][] = [];
  for await (const token of tokenizeRtf(toByteSource(rtf), {signal: new AbortController().signal})) {
    if (token.kind === "open") stack.push(kerning);
    if (token.kind === "close") kerning = stack.pop()!;
    if (token.kind === "control") {
      if (token.name === "pard") body = true;
      if (token.name === "par") body = false;
      if (token.name === "plain") kerning = null;
      if (token.name === "kerning") kerning = token.parameter!;
    }
    if (token.kind === "byte" && body) result.push([String.fromCharCode(token.byte), kerning]);
  }
  return result;
}

// Exact ODT inputs and per-run controls recorded with @matbee/libreoffice-converter
// 2.7.2, LibreOffice WASM 24.8.8 (d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1).
// Adding only these controls matched reference RTF rereads at 72/144/288 DPI.
// Absent-property controls target reference RTF, whose layout differs from ODT.
for (const sample of recorded) it(`preserves recorded ODT-to-RTF kerning: ${sample.name}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-rtf-kerning/${sample.name}.odt`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
  const rtf = await convert(input);
  assert.deepEqual(await runs(rtf), sample.runs.flatMap(({text, kerning}) => Array.from(text, character => [character, kerning])));
  assert.ok(rtf.includes(sample.font + ";"));
  // previousRtf records the current pre-fix writer. Removing only the new controls
  // must preserve every pre-existing output byte, apart from the subsequently
  // added default paragraph font alignment:
  // text/order, font, size, color, page geometry and all surrounding properties.
  assert.equal(rtf.replaceAll("\\kerning0 ", "").replaceAll("\\kerning1 ", "").replaceAll("\\faauto ", ""), sample.previousRtf);
});

it("keeps absent kerning distinct across nested spans and inherited named paragraph styles", async () => {
  const encode = (text: string) => new TextEncoder().encode(text);
  const input = createStoredZipArchive({
    "styles.xml": encode(`<office:document-styles><office:styles>
      <style:default-style style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="12pt" fo:color="#222222"/></style:default-style>
      <style:style style:name="Base" style:family="paragraph"><style:text-properties style:letter-kerning="false"/></style:style>
      <style:style style:name="Child" style:family="paragraph" style:parent-style-name="Base"/>
    </office:styles></office:document-styles>`),
    "content.xml": encode(`<office:document-content><office:automatic-styles>
      <style:style style:name="On" style:family="text"><style:text-properties style:letter-kerning="true"/></style:style>
      <style:style style:name="Off" style:family="text"><style:text-properties style:letter-kerning="false"/></style:style>
    </office:automatic-styles><office:body><office:text>
      <text:p>A<text:span text:style-name="On">B<text:span text:style-name="Off">C</text:span>D</text:span>E</text:p>
      <text:p text:style-name="Child">F</text:p>
    </office:text></office:body></office:document-content>`)
  });
  assert.deepEqual(await runs(await convert(input)), [["A", null], ["B", 1], ["C", 0], ["D", 1], ["E", null], ["F", 0]]);
});

it("restores inherited kerning after a span override through the file API", async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-rtf-kerning/odt-rtf-kerning-arial-mixed-true-false.odt", import.meta.url)));
  assert.deepEqual(await runs(await convert(input, "file")), [
    ...Array.from("AV ", text => [text, 1]), ...Array.from("AV", text => [text, 0]), ...Array.from(" AV.", text => [text, 1])
  ]);
});
