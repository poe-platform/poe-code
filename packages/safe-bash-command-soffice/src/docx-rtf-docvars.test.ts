import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {renderRtf} from "safe-bash-command-unrtf";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-rtf-docvars.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array) => new TextDecoder().decode(value);
function input(settings = reference.parts["word/settings.xml"]) {
  return createStoredZipArchive(Object.fromEntries(Object.entries({...reference.parts, "word/settings.xml": settings}).map(([name, value]) => [name, encode(value)])));
}
const settings = (variables: string) => `<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docVars>${variables}</w:docVars></w:settings>`;

it("preserves unused declarations from the recorded WASM export without inventing fields", async () => {
  const fs = createMemoryFuseFileSystem(), source = input();
  await writeFuseFile(fs, "/input.docx", source);
  let diagnostic = "";
  const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--headless", "--convert-to", "rtf", "--outdir", "/", "/input.docx"]),
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
    stderr: {async write(bytes) {diagnostic += decode(bytes);}}
  });
  assert.equal(result.exitCode, 0, diagnostic);
  const output = await readFuseFile(fs, "/input.rtf"), rtf = decode(output);
  for (const declaration of reference.declarations) assert.ok(rtf.includes(declaration), declaration);
  assert.equal(rtf.split("\\docvar ").length - 1, 2);
  assert.equal(rtf.includes("\\field"), false);
  let text = "";
  for await (const bytes of renderRtf(toByteSource(output), {format: "text", signal: new AbortController().signal})) text += decode(bytes);
  assert.equal(text.trim(), reference.text);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
});

it("escapes exact names and string values, including empty and chunked Unicode values", async () => {
  const large = "x".repeat(16383) + "😀" + "y".repeat(16384);
  const source = input(settings('<w:docVar w:name="MiX{\\é&quot;" w:val="  A&amp;B {\\} 中文 😀&#9;&#10;&#13;  "/>' +
    '<w:docVar w:name="Empty" w:val=""/><w:docVar w:name="\uFEFFNumber" w:val="\uFEFF0042"/>' + `<w:docVar w:name="Large" w:val="${large}"/>`));
  const files = new Map([["/input.docx", source]]);
  const result = await runSofficeCli(["--convert-to", "rtf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const rtf = decode(files.get("/input.rtf")!);
  assert.ok(rtf.includes('{\\*\\docvar {MiX\\{\\\\\\u233?"}{  A&B \\{\\\\\\} \\u20013?\\u25991? \\u-10179?\\u-8704?\\tab \\line \\u13?  }}'));
  assert.ok(rtf.includes("{\\*\\docvar {Empty}{}}"));
  assert.ok(rtf.includes("{\\*\\docvar {\\u-257?Number}{\\u-257?0042}}"));
  assert.ok(rtf.includes(`{\\*\\docvar {Large}{${"x".repeat(16383)}\\u-10179?\\u-8704?${"y".repeat(16384)}}}`));
  assert.deepEqual(files.get("/input.docx"), source);
});

for (const failure of ["limit", "cancel"] as const) it(`preserves input, destination and cleanup on declaration ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), source = input(settings(`<w:docVar w:name="Large" w:val="${"x".repeat(32768)}"/>`));
  await writeFuseFile(fs, "/input.docx", source);
  await writeFuseFile(fs, "/input.rtf", encode("saved"));
  let diagnostic = "";
  const execution = runSofficeFileCli(["--convert-to", "rtf", "/input.docx"], {
    filesystem: fs, signal: controller.signal, limits: failure === "limit" ? {maxOutputBytes: 10000} : {},
    stdout: {async write() {if (failure === "cancel") controller.abort(new Error("cancel"));}},
    stderr: {async write(bytes) {diagnostic += decode(bytes);}}
  });
  if (failure === "cancel") await assert.rejects(execution, {message: "cancel"});
  else {
    assert.equal((await execution).exitCode, 1);
    assert.ok(diagnostic.includes("outputBytes"), diagnostic);
  }
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
  assert.equal(decode(await readFuseFile(fs, "/input.rtf")), "saved");
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
});
