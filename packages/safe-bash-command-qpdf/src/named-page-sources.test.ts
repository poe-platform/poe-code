import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument, dictGet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createQpdfCommand, runQpdfCli } from "./index.js";

const sources = new Map(["a", "b"].map(name => [
  `${name}.pdf`, readFileSync(new URL(`./fixtures/omitted-ranges/${name}.pdf`, import.meta.url))
]));

function pages(bytes: Uint8Array) {
  const document = PdfDocument.load(bytes);
  return document.getPages().map(page => {
    const contents = document.cos.resolve(dictGet(page.dict, "Contents"));
    assert.equal(contents?.kind, "stream");
    return {
      size: page.getSize(),
      mediaBox: page.getMediaBox(),
      rotation: page.getRotation(),
      text: page.extractText(),
      content: contents?.kind === "stream" ? Buffer.from(document.cos.decodeStream(contents)) : undefined
    };
  });
}

const originalPages = [...sources.values()].flatMap(pages);
// Page orders recorded with upstream QPDF 12.4.3 for the supplied A/B fixtures.
for (const retained of [false, true]) for (const [flags, order] of [
  ["--pages --file=. --range=5,1 --file=b.pdf --range=3-1 --", [4, 0, 7, 6, 5]],
  ["--collate=1,2 --pages --file=a.pdf --range=5,1 --file=b.pdf --range=3-1 --", [4, 7, 6, 0, 5]],
  ["--collate=1,2,1 --pages --file=. --range=5,1 --file=b.pdf --range=3-1 --file=. --range=2,2 --", [4, 7, 6, 1, 0, 5, 1]],
  ["--collate=1,2,1 --pages . 5,1 b.pdf 3-1 . 2,2 --", [4, 7, 6, 1, 0, 5, 1]],
  ["--pages --file=. --file=b.pdf --range=3-1 --", [0, 1, 2, 3, 4, 7, 6, 5]],
  ["--pages --file=b.pdf -- --force-version=1.7", [5, 6, 7]],
  ["--pages --file=. --range=99 --", null],
  ["--pages --file=missing.pdf --range=1 --", null],
  ["--collate=1,2 --pages --file=. --range=1 --", null]
] as const) it(`handles named page sources (${retained ? "retained" : "buffered"}): ${flags}`, async () => {
  const seed = Buffer.from("KEEP");
  const args = ["a.pdf", ...flags.split(" "), "out.pdf"];
  let output: Uint8Array;
  if (retained) {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch");
    for (const [name, bytes] of sources) await writeFuseFile(fs, `/${name}`, bytes);
    await writeFuseFile(fs, "/out.pdf", seed);
    const stderr: Uint8Array[] = [];
    const result = await createQpdfCommand().execute({
      command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
      signal: new AbortController().signal,
      stdin: (async function* (): AsyncGenerator<Uint8Array> {})(),
      stdout: { async write() { assert.fail("Unexpected stdout"); } },
      stderr: { async write(bytes) { stderr.push(bytes); } }
    });
    assert.equal(result.exitCode, order === null ? 2 : 0, Buffer.concat(stderr).toString());
    output = await readFuseFile(fs, "/out.pdf");
    for (const [name, bytes] of sources) assert.deepEqual(Buffer.from(await readFuseFile(fs, `/${name}`)), bytes);
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["a.pdf", "b.pdf", "out.pdf", "scratch"]);
  } else {
    const files = new Map<string, Uint8Array>([...sources, ["out.pdf", seed]]);
    const result = await runQpdfCli(args, files);
    assert.equal(result.exitCode, order === null ? 2 : 0, result.stderr);
    output = files.get("out.pdf")!;
    for (const [name, bytes] of sources) assert.deepEqual(files.get(name), bytes);
  }
  if (order === null) assert.deepEqual(Buffer.from(output), seed);
  else assert.deepEqual(pages(output), order.map(index => originalPages[index]));
});
