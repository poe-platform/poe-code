import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeFileCli} from "./index.js";

const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const fixture = (kind: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-numpages-formats/${kind}.docx`, import.meta.url)));
function inspect(output: Uint8Array) {
  const rtf = decode(output);
  // Recorded LibreOfficeDev 24.8.8.0.0 / converter 2.7.2 rereads these as
  // 3, iii, III, c, C, 3, iii, 3. Keep the instructions live, not cached text.
  const instructions = rtf.split("{\\*\\fldinst ").slice(1).map(part => part.slice(0, part.indexOf("}")));
  assert.deepEqual(instructions, ["", "roman", "ROMAN", "alphabetic", "ALPHABETIC", "ARABIC", "roman", ""].map(format => `NUMPAGES${format ? ` \\\\* ${format}` : ""}`));
  assert.equal(rtf.split("{\\field").length - 1, 8);
  assert.equal(rtf.split("\\page\n").length - 1, 2);
  assert.ok(!rtf.includes("77"), "stale caches must not become literal text");
  assert.ok(!rtf.includes("\\fldlock"), "total-page fields must remain editable");
}

for (const kind of ["simple", "complex"]) it(`retains all eight live RTF NUMPAGES formats through the command (${kind})`, async () => {
  const fs = createMemoryFuseFileSystem(), input = fixture(kind), original = input.slice();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    const args = ["--headless", "--convert-to", "rtf", "--outdir", "/output", "/source.docx"];
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    inspect(await readFuseFile(fs, "/output/source.rtf"));
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => decode(entry.name)), ["source.rtf"]);
  } finally {await fs.destroy();}
});

it("retains formatted RTF total-page fields through the memory SDK", async () => {
  const input = fixture("simple"), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "rtf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.rtf")!);
  assert.deepEqual(files.get("/source.docx"), original);
});

for (const mode of ["convert", "output limit", "cancel"] as const) it(`preserves formatted NUMPAGES through the file SDK: ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), input = fixture("complex"), saved = new TextEncoder().encode("previous");
  const controller = new AbortController(), failure = new Error(mode);
  try {
    await writeFuseFile(fs, "/source.docx", input);
    await writeFuseFile(fs, "/source.rtf", saved);
    let diagnostic = "";
    const result = runSofficeFileCli(["--convert-to", "rtf", "/source.docx"], {
      filesystem: mode === "cancel" ? {...fs, async publish(...args) {controller.abort(failure); return fs.publish!(...args);}} : fs,
      signal: controller.signal, limits: mode === "output limit" ? {maxOutputBytes: 100} : {},
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}
    });
    if (mode === "convert") {
      assert.equal((await result).exitCode, 0);
      inspect(await readFuseFile(fs, "/source.rtf"));
    } else {
      if (mode === "cancel") await assert.rejects(result, error => error === failure);
      else {
        assert.equal((await result).exitCode, 1);
        assert.ok(diagnostic.includes("outputBytes limit exceeded"), diagnostic);
      }
      assert.deepEqual(await readFuseFile(fs, "/source.rtf"), saved);
    }
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.rtf"]);
  } finally {await fs.destroy();}
});
