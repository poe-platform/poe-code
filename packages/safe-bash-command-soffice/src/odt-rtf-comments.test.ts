import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

// Recorded @matbee/libreoffice-converter 2.7.2, LibreOfficeDev 24.8.8.0.0.
// These ODT annotations have point anchors, without annotation-end elements.
// WASM preserves Unicode bodies and paragraphs; its legacy author encoding
// replaces unsupported characters. Our Unicode author controls retain them.
const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/odt-rtf-comments/${name}.odt`, import.meta.url)));

function check(bytes: Uint8Array, name: string) {
  const rtf = new TextDecoder().decode(bytes), count = name === "none" ? 0 : name === "single" ? 1 : 2;
  assert.equal(rtf.split("\\annotation").length - 1, count);
  assert.equal(rtf.split("\\atndate -2015295488").length - 1, count);
  for (const control of ["atrfstart", "atrfend", "atnref"])
    assert.ok(!rtf.includes(`\\${control}`), `Point comments must not emit ${control}`);
  if (count) {
    assert.ok(rtf.indexOf("Before ") < rtf.indexOf("\\annotation"));
    assert.ok(rtf.indexOf("\\annotation") < rtf.indexOf("after."));
  }
  if (name === "single") {
    assert.ok(rtf.includes("{\\*\\atnauthor Review Author}"));
    assert.ok(rtf.includes("COMMENT MARKER"));
  }
  if (name === "pair") {
    assert.ok(rtf.includes("R\\u233?vision \\u945?\\par Second line"));
    assert.ok(rtf.includes("Comment \\u946?\\par Second line"));
    assert.ok(rtf.includes("{\\*\\atnauthor Zo\\u235? \\u321?ukasz}"));
    assert.ok(rtf.includes("{\\*\\atnauthor Reviewer \\u20108?}"));
    assert.ok(rtf.indexOf("Second body paragraph.") < rtf.lastIndexOf("\\annotation"));
    assert.ok(rtf.lastIndexOf("\\annotation") < rtf.indexOf("tail."));
  }
}

for (const name of ["none", "single", "pair"]) it(`exports recorded ${name} ODT comments through the async API`, async () => {
  const source = await fixture(name), original = source.slice(), files = new Map([["/input.odt", source]]);
  const result = await runSofficeCli(["--convert-to", "rtf", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  check(files.get("/input.rtf")!, name);
  assert.deepEqual(source, original);
  const reread = await runSofficeCli(["--convert-to", "txt", "/input.rtf"], files);
  assert.equal(reread.exitCode, 0, reread.stderr);
  assert.equal(new TextDecoder().decode(files.get("/input.txt")!), name === "pair" ? "Before after.\n\nSecond body paragraph. tail.\n" : "Before after.\n\nSecond body paragraph.\n");
});

for (const api of ["file", "command"]) for (const mode of ["success", "limit", "cancel"]) it(`${api} comment RTF ${mode} preserves source and atomic output`, async () => {
  const source = await fixture("pair"), original = source.slice(), prior = new TextEncoder().encode("prior output"), backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (mode === "cancel") controller.abort();
    return backing.publish!(...args);
  }};
  try {
    await writeFuseFile(fs, "/input.odt", source);
    await writeFuseFile(fs, "/input.rtf", prior);
    let stderr = "";
    const options = mode === "limit" ? {limits: {maxOutputBytes: 700}} : {};
    const args = ["--convert-to", "rtf", "/input.odt"], stdout = {async write() {}}, errors = {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}};
    const command = createSofficeCommand(options);
    const execution = api === "file" ? runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, stdout, stderr: errors, ...options})
      : command.execute({command: command.name, cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), stdout, stderr: errors});
    if (mode === "cancel") await assert.rejects(async () => execution, {name: "AbortError"});
    else if (mode === "limit") await assert.rejects(async () => execution, {message: "Output byte limit exceeded"});
    else assert.equal((await execution).exitCode, 0, stderr);
    if (mode === "success") check(await readFuseFile(fs, "/input.rtf"), "pair");
    else assert.deepEqual(await readFuseFile(fs, "/input.rtf"), prior);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.rtf"]);
  } finally {await backing.destroy();}
});

it("sync RTF keeps its existing explicit async requirement and leaves files intact", async () => {
  const source = await fixture("single"), files = new Map([["/input.odt", source]]);
  const result = runSofficeCliSync(["--convert-to", "rtf", "/input.odt"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("requires the asynchronous"));
  assert.equal(files.size, 1);
});


it("streams long Unicode point comments at empty, paragraph-end, and table anchors", async () => {
  const long = "x".repeat(16383) + "😀é", comment = (body: string) => `<office:annotation><text:p>${body}<text:line-break/>Soft break</text:p><text:p>Next {paragraph} \\ end</text:p></office:annotation>`;
  const source = createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"><office:body><office:text><text:p>${comment("Empty")}</text:p><text:p>Before ${comment(long)}</text:p><table:table><table:table-row><table:table-cell><text:p>Cell ${comment("Table")} tail.</text:p></table:table-cell></table:table-row></table:table></office:text></office:body></office:document-content>`)});
  const files = new Map([["/input.odt", source]]), original = source.slice();
  const result = await runSofficeCli(["--convert-to", "rtf", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const rtf = new TextDecoder().decode(files.get("/input.rtf")!);
  assert.equal(rtf.split("\\annotation").length - 1, 3, JSON.stringify({empty: rtf.includes("Empty"), table: rtf.includes("Table"), long: rtf.includes("x".repeat(100))}));
  assert.ok(rtf.includes("x".repeat(16383) + "\\u-10179?\\u-8704?\\u233?\\line Soft break\\par Next \\{paragraph\\} \\\\ end"));
  assert.ok(rtf.indexOf("\\annotation") < rtf.indexOf("Before"));
  assert.ok(rtf.lastIndexOf("\\annotation") > rtf.indexOf("Cell "));
  assert.ok(rtf.lastIndexOf("\\annotation") < rtf.indexOf("tail."));
  assert.ok(!rtf.includes("\\atndate"));
  assert.deepEqual(source, original);
});
