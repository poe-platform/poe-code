import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

// Recorded @matbee/libreoffice-converter 2.7.2, LibreOfficeDev 24.8.8.0.0:
// zero, one, and two comments; ranges MARKER and Second body paragraph.;
// initials RA, date 2026-01-01T00:00:00Z (DTTM -2015295488).
// Unicode comment text and paragraph boundaries survive editable rereads.
const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/docx-rtf-comments/${name}.docx`, import.meta.url)));

function check(bytes: Uint8Array, name: string) {
  const rtf = new TextDecoder().decode(bytes), count = name === "none" ? 0 : name === "single" ? 1 : 2;
  assert.equal(rtf.split("\\annotation").length - 1, count);
  for (const control of ["atrfstart", "atrfend", "atnref", "atnid RA", "atndate -2015295488"])
    assert.equal(rtf.split(`\\${control}`).length - 1, count, control);
  const groups = (control: string) => rtf.split(`{\\*\\${control} `).slice(1).map(value => value.slice(0, value.indexOf("}")));
  assert.deepEqual(groups("atrfstart"), groups("atrfend"));
  assert.deepEqual(groups("atrfstart"), groups("atnref"));
  if (count) {
    assert.ok(rtf.indexOf("Before ") < rtf.indexOf("\\atrfstart"));
    assert.ok(rtf.indexOf("\\atrfstart") < rtf.indexOf("MARKER"));
    assert.ok(rtf.indexOf("MARKER") < rtf.indexOf("\\atrfend"));
    assert.ok(rtf.indexOf("\\annotation") < rtf.indexOf(" after."));
  }
  if (name === "single") {
    assert.deepEqual(groups("atnauthor"), ["Review Author"]);
    assert.ok(rtf.includes("COMMENT MARKER"));
  }
  if (name === "pair") {
    assert.ok(rtf.includes("R\\u233?vision \\u945?\\par Second line"));
    assert.ok(rtf.includes("Comment \\u946?\\par Second line"));
    const start = rtf.lastIndexOf("\\atrfstart"), end = rtf.lastIndexOf("\\atrfend");
    assert.ok(start < rtf.indexOf("Second body paragraph.") && rtf.indexOf("Second body paragraph.") < end);
  }
}

for (const name of ["none", "single", "pair"]) it(`exports recorded ${name} DOCX comments through the async API`, async () => {
  const source = await fixture(name), original = source.slice(), files = new Map([["/input.docx", source]]);
  const result = await runSofficeCli(["--convert-to", "rtf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  check(files.get("/input.rtf")!, name);
  assert.deepEqual(source, original);
  const reread = await runSofficeCli(["--convert-to", "txt", "/input.rtf"], files);
  assert.equal(reread.exitCode, 0, reread.stderr);
  assert.equal(new TextDecoder().decode(files.get("/input.txt")!), "Before MARKER after.\n\nSecond body paragraph.\n");
});

for (const api of ["file", "command"]) for (const mode of ["success", "limit", "cancel"]) it(`${api} comment RTF ${mode} preserves source and atomic output`, async () => {
  const source = await fixture("pair"), original = source.slice(), prior = new TextEncoder().encode("prior output"), backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (mode === "cancel") controller.abort();
    return backing.publish!(...args);
  }};
  try {
    await writeFuseFile(fs, "/input.docx", source);
    await writeFuseFile(fs, "/input.rtf", prior);
    let stderr = "";
    const options = mode === "limit" ? {limits: {maxOutputBytes: 700}} : {};
    const args = ["--convert-to", "rtf", "/input.docx"], stdout = {async write() {}}, errors = {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}};
    const command = createSofficeCommand(options);
    const execution = api === "file" ? runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, stdout, stderr: errors, ...options})
      : command.execute({command: command.name, cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), stdout, stderr: errors});
    if (mode === "cancel") await assert.rejects(async () => execution);
    else {
      assert.equal((await execution).exitCode, mode === "success" ? 0 : 1, stderr);
      if (mode === "limit") assert.ok(stderr.includes("outputBytes limit exceeded"), stderr);
    }
    if (mode === "success") check(await readFuseFile(fs, "/input.rtf"), "pair");
    else assert.deepEqual(await readFuseFile(fs, "/input.rtf"), prior);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
  } finally {await backing.destroy();}
});

it("sync RTF keeps its existing explicit async requirement and leaves files intact", async () => {
  const source = await fixture("single"), files = new Map([["/input.docx", source]]);
  const result = runSofficeCliSync(["--convert-to", "rtf", "/input.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("requires the asynchronous"));
  assert.equal(files.size, 1);
});


it("binds crossing ranges and point comments without confusing paragraph and line breaks", async () => {
  const encode = (text: string) => new TextEncoder().encode(text);
  const source = createStoredZipArchive({
    "word/document.xml": encode('<w:document xmlns:w="w"><w:body><w:p><w:commentRangeStart w:id="7"/><w:r><w:t>First</w:t></w:r></w:p><w:p><w:commentRangeStart w:id="3"/><w:r><w:t>café 😀</w:t></w:r><w:commentRangeEnd w:id="7"/><w:r><w:commentReference w:id="7"/><w:t> last</w:t></w:r><w:commentRangeEnd w:id="3"/><w:r><w:commentReference w:id="3"/><w:commentReference w:id="8"/></w:r></w:p></w:body></w:document>'),
    "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="c" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="review/comments.xml"/></Relationships>'),
    "word/review/comments.xml": encode('<w:comments xmlns:w="w"><w:comment w:id="3" w:author="A{B}" w:initials="\\AB"><w:p><w:r><w:t>second</w:t></w:r></w:p></w:comment><w:comment w:id="7"><w:p><w:r><w:t>one</w:t><w:br/><w:t>line</w:t></w:r></w:p><w:p/><w:p><w:r><w:t>three</w:t></w:r></w:p></w:comment><w:comment w:id="8"><w:p><w:r><w:t>point</w:t></w:r></w:p></w:comment></w:comments>')
  }), files = new Map([["/input.docx", source]]);
  const result = await runSofficeCli(["--convert-to", "rtf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const rtf = new TextDecoder().decode(files.get("/input.rtf")!);
  assert.equal(rtf.split("\\annotation").length - 1, 3);
  assert.equal(rtf.split("\\atrfstart").length - 1, 2);
  assert.equal(rtf.split("\\atrfend").length - 1, 2);
  assert.equal(rtf.split("\\atnref").length - 1, 2);
  assert.ok(rtf.includes("one\\line line\\par \\par three"), rtf);
  assert.ok(rtf.includes("{\\*\\atnauthor A\\{B\\}}"));
  assert.ok(rtf.includes("{\\*\\atnid \\\\AB}"));
  const starts = rtf.split("{\\*\\atrfstart ").slice(1).map(part => part.split("}")[0]);
  const ends = rtf.split("{\\*\\atnref ").slice(1).map(part => part.split("}")[0]);
  assert.deepEqual(starts, ends, "crossing ranges retain identity independent of definition order");
  assert.ok(rtf.indexOf("First") < rtf.indexOf("café".replace("é", "\\u233?")));
});
