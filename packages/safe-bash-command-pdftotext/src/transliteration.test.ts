import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument, cosDict, cosName, cosStream, dictSet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftotextCommand, extractPdfToTextBytes } from "./index.js";
import { applyPopplerOutputEncoding, encodePopplerChunks } from "./output-encoding.js";

// Expected substitutions from Poppler's ASCII7 and Latin1 Unicode maps.
const source = "A © B ® C • D ™ E ½ F æ G ‘x’ H";
const cases = [
  ["ASCII7", "A (c) B (R) C * D TM E 1/2 F ae G `x' H"],
  ["Latin1", "A © B ® C · D TM E ½ F æ G `x' H"],
] as const;

function pdf(): Uint8Array {
  const doc = PdfDocument.create();
  const page = doc.addPage();
  const font = doc.cos.allocateObject(cosDict({
    Type: cosName("Font"), Subtype: cosName("Type1"),
    BaseFont: cosName("Helvetica"), Encoding: cosName("WinAnsiEncoding")
  }));
  dictSet(page.getResourcesDict(), "Font", cosDict({ F1: font }));
  dictSet(page.dict, "Contents", doc.cos.allocateObject(cosStream(new TextEncoder().encode(
    "BT /F1 12 Tf 72 700 Td (A \\251 B \\256 C \\225 D \\231 E \\275 F \\346 G \\221x\\222 H) Tj ET"
  ))));
  return doc.save();
}

for (const [encoding, expected] of cases) {
  test(`${encoding} preserves Poppler symbol substitutions`, () => {
    assert.equal(applyPopplerOutputEncoding(source, encoding), expected);
    assert.equal(applyPopplerOutputEncoding("¼ ½ ¾ Æ æ café ﬁ", encoding),
      encoding === "ASCII7" ? "1/4 1/2 3/4 AE ae cafe fi" : "¼ ½ ¾ Æ æ café fi");
  });

  test(`${encoding} handles multibyte characters split across chunks`, async () => {
    const input = new TextEncoder().encode(source);
    const chunks = (async function* () { for (const byte of input) yield Uint8Array.of(byte); })();
    const output: Uint8Array[] = [];
    for await (const chunk of encodePopplerChunks(chunks, encoding, "unix")) output.push(chunk);
    assert.deepEqual(Buffer.concat(output), Buffer.from(expected, "latin1"));
  });

  for (const mode of [[], ["-raw"], ["-layout"]]) {
    test(`${encoding} emits Poppler substitutions through buffered and retained ${mode.join(" ") || "default"} output`, async () => {
      const input = pdf();
      const ending = mode.includes("-raw") ? "\f" : mode.includes("-layout") ? "\n\f" : "\n\n\f";
      const text = expected + ending;
      const buffered = extractPdfToTextBytes(input, [...mode, "-enc", encoding, "-", "-"]);
      assert.equal(buffered.exitCode, 0, buffered.stderr);
      assert.equal(buffered.output, text);
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.pdf", input);
      for (const destination of ["-", "output.txt"]) {
        const args = createCommandArguments([...mode, "-enc", encoding, "input.pdf", destination]);
        const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
        const result = await createPdftotextCommand().execute({
          command: "pdftotext", args: args.args, argumentValues: args, cwd: "/", env: {}, fs: fs,
          signal: new AbortController().signal,
          stdin: (async function* () {})(),
          stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } },
          stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } }
        });
        assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
        const actual = destination === "-" ? Buffer.concat(stdout) : Buffer.from(await readFuseFile(fs, "/output.txt"));
        assert.deepEqual(actual, Buffer.from(text, "latin1"));
      }
    });
  }
}

test("Unicode output retains the original symbols", () => {
  for (const encoding of ["UTF-8", "UTF-16"]) assert.equal(applyPopplerOutputEncoding(source, encoding), source);
});
