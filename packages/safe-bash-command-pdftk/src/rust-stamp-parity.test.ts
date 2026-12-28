import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import {assert, it} from "vitest";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs";
import {createCommandArguments} from "safe-bash-contracts";
import {createPdftkCommand, runPdftkCli} from "./index.js";
import fixtures from "../../../tests/fixtures/media/pdftk-stamp-parity.json" with {type: "json"};

for (const fixture of fixtures) it(`preserves both JavaScript stamp routes: ${fixture.name}`, async () => {
  const input = Uint8Array.from(atob(fixture.input), char => char.charCodeAt(0));
  const stamp = Uint8Array.from(atob(fixture.stamp), char => char.charCodeAt(0));
  // The shared Rust fixtures predate PDFtk's source MediaBox clipping. Keep
  // their placement/content expectations and include the JavaScript clip.
  const source = PdfDocument.load(stamp).getPage(0);
  const [x0, y0, x1, y1] = source.getMediaBox();
  const sourceContent = new TextDecoder().decode(source.getRawContentStream());
  assert.ok(fixture.content.includes(`\n\n${sourceContent}`));
  const content = fixture.content.replace(`\n\n${sourceContent}`, `\n${x0} ${y0} ${x1 - x0} ${y1 - y0} re W n\n\n${sourceContent}`);
  const files = new Map([["in", input], ["stamp", stamp]]);
  const buffered = await runPdftkCli(fixture.args, files);
  assert.deepEqual([buffered.exitCode, buffered.stdout, buffered.stderr], [fixture.status, fixture.stdout, fixture.stderr]);
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/in", input); await writeFuseFile(fs, "/stamp", stamp);
  let stdout = "", stderr = "";
  const carrier = createCommandArguments(fixture.args);
  const result = await createPdftkCommand().execute({
    command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: {TMPDIR: "/scratch"}, fs:fs,
    signal: new AbortController().signal, stdin: (async function* (): AsyncGenerator<Uint8Array> {})(),
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [fixture.status, fixture.stdout, fixture.stderr]);
  for (const bytes of [files.get("out")!, await readFuseFile(fs, "/out")]) {
    const doc = PdfDocument.load(bytes);
    assert.equal(doc.getPageCount(), fixture.pages);
    assert.equal(new TextDecoder().decode(doc.getPage(0).getRawContentStream()), content);
  }
  assert.deepEqual(files.get("in"), input); assert.deepEqual(files.get("stamp"), stamp);
  assert.deepEqual(await readFuseFile(fs, "/in"), input);
  assert.deepEqual(await readFuseFile(fs, "/stamp"), stamp);
  assert.deepEqual([...files.keys()].sort(), ["in", "out", "stamp"]);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["in", "out", "scratch", "stamp"]);
  assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
});
