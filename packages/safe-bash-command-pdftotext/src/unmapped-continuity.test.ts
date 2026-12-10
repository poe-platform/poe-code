import { readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PdfDocument, dictGet, dictSet, cosStream } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftotextCommand, runPdftotextCli } from "./index.js";

const fixture = readFileSync(new URL("../../pdf-ast/src/fixtures/pdfbox-GlyphLayoutBidi.pdf", import.meta.url));
const cases = [{ name: "unmapped painted CID", input: fixture, logical: [
  "\u202bﺤﮟ ا ٓں ﯽ ﺳﻬﺮ رﻣﺼﺎں \u202a 1447\u202cﻫﺤﺮى\u202c",
  "\u202b\u202a Good afternoon\u202cاﻟﺴ م ﻋﻠ ﻜﻢ \u202aGuten Tag\u202c\u202c",
] }];
const mapped = PdfDocument.load(fixture);
const fonts = mapped.cos.resolveDict(dictGet(mapped.getPage(0).getResourcesDict(), "Font"))!;
const font = mapped.cos.resolveDict(dictGet(fonts, "F1"))!;
const cmap = mapped.cos.resolve(dictGet(font, "ToUnicode"))!;
assert.equal(cmap.kind, "stream");
if (cmap.kind !== "stream") throw new Error("Missing fixture CMap");
const source = new TextDecoder().decode(mapped.cos.decodeStream(cmap));
dictSet(font, "ToUnicode", mapped.cos.allocateObject(cosStream(new TextEncoder().encode(
  source.replace("26 beginbfrange", "27 beginbfrange").replace("endbfrange", "<0035> <0035> <0641>\nendbfrange")
))));
cases.push({ name: "mapped CID control", input: Buffer.from(mapped.save()), logical: cases[0]!.logical.map(line => line.replace("ں ﯽ", "ں فﯽ")) });
for (const flags of [[], ["-layout"]]) for (const { name, input, logical } of cases) {
  test(`Arabic logical characters and controls in both command paths: ${flags} ${name}`, async () => {
    const args = [...flags, "/arabic.pdf", "-"];
    const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/arabic.pdf", input);
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [], argumentValues = createCommandArguments(args);
    const result = await createPdftotextCommand().execute({
      command: "pdftotext", args: argumentValues.args, argumentValues, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
      stdin: (async function* () {})(), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
    });
    assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
    const buffered = await runPdftotextCli(args, new Map([["/arabic.pdf", input]]));
    assert.equal(buffered.exitCode, 0, buffered.stderr);
    for (const output of [Buffer.concat(stdout).toString(), buffered.output]) {
      const lines = output.split("\n").map(line => line.replaceAll("\f", "").trim()).filter(Boolean);
      assert.deepEqual(lines, logical);
    }
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  });
}
