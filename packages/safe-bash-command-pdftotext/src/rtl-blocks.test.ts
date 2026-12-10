import { readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PdfDocument, dictGet, dictSet, cosStream } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftotextCommand, runPdftotextCli } from "./index.js";

const fixture = readFileSync(new URL("../../pdf-ast/src/fixtures/pdfbox-GlyphLayoutBidi.pdf", import.meta.url));
for (const mapped of [false, true]) for (const singleRow of [false, true]) {
  const doc = PdfDocument.load(fixture), page = doc.getPage(0);
  const stream = doc.cos.resolve(dictGet(page.pageDict, "Contents"))!;
  assert.equal(stream.kind, "stream");
  if (stream.kind !== "stream") throw new Error("Missing fixture content");
  const content = new TextDecoder().decode(doc.cos.decodeStream(stream));
  assert.equal(content.split("[147.00064 ").length, 2);
  let separated = content.replace("[147.00064 ", "[-9852.99936 ");
  if (singleRow) separated = separated.slice(0, separated.indexOf("ET") + 2);
  page.setRawContentStream(separated);
  if (mapped) {
    const fonts = doc.cos.resolveDict(dictGet(page.getResourcesDict(), "Font"))!;
    const font = doc.cos.resolveDict(dictGet(fonts, "F1"))!;
    const cmap = doc.cos.resolve(dictGet(font, "ToUnicode"))!;
    assert.equal(cmap.kind, "stream");
    if (cmap.kind !== "stream") throw new Error("Missing fixture CMap");
    const source = new TextDecoder().decode(doc.cos.decodeStream(cmap));
    dictSet(font, "ToUnicode", doc.cos.allocateObject(cosStream(new TextEncoder().encode(
      source.replace("26 beginbfrange", "27 beginbfrange").replace("endbfrange", "<0035> <0035> <0641>\nendbfrange")
    ))));
  }
  const input = doc.save();
  // Poppler 24.02.0: the right block precedes the left, then the lower mixed line.
  const logical = [
    `\u202bﺤﮟ ا ٓں${mapped ? " ف" : ""}\u202c`,
    "\u202bﯽ ﺳﻬﺮ رﻣﺼﺎں \u202a 1447\u202cﻫﺤﺮى\u202c",
    ...singleRow ? [] : ["\u202b\u202a Good afternoon\u202cاﻟﺴ م ﻋﻠ ﻜﻢ \u202aGuten Tag\u202c\u202c"],
  ];
  for (const mode of ["logical", "bbox", "layout"]) test(`RTL blocks in both command paths (mapped=${mapped}, singleRow=${singleRow}, mode=${mode})`, async () => {
    const bbox = mode === "bbox";
    const args = [...bbox ? ["-bbox-layout"] : mode === "layout" ? ["-layout"] : [], "/arabic.pdf", "-"];
    const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/arabic.pdf", input);
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [], argumentValues = createCommandArguments(args);
    const result = await createPdftotextCommand().execute({
      command: "pdftotext", args: argumentValues.args, argumentValues, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
      stdin: (async function* () {})(), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
    });
    assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
    assert.equal(Buffer.concat(stderr).toString(), "");
    const buffered = await runPdftotextCli(args, new Map([["/arabic.pdf", input]]));
    assert.equal(buffered.exitCode, 0, buffered.stderr);
    assert.equal(buffered.stderr, "");
    for (const output of [Buffer.concat(stdout).toString(), buffered.output]) {
      if (bbox) {
        const xMins = output.split("<block ").slice(1).map(block => Number(block.split('xMin="')[1]!.split('"')[0]));
        assert.deepEqual(xMins, [mapped ? 263.22 : 271.704, 12, ...singleRow ? [] : [12]]);
      } else if (mode === "layout") {
        assert.equal(output, buffered.output);
        assert.equal(output.split("\n")[0], logical[1] + " ".repeat(singleRow ? 3 : 18) + logical[0]);
      } else assert.deepEqual(output.split("\n").filter(line => line && line !== "\f"), logical);
    }
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  });
}
