import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/odt-encoded-spaces.json" with {type: "json"};

const encoder = new TextEncoder();
const document = (body: string) => createStoredZipArchive({"content.xml": encoder.encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:text><text:p>${body}</text:p></office:text></office:body></office:document-content>`)});

for (const sample of reference.cases) for (const filter of ["Text (encoded)", "Text"]) {
  it(`matches recorded ODT ${sample.name} spaces through ${filter}`, async () => {
    const input = new Uint8Array(Buffer.from(sample.inputBase64, "base64"));
    assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.odt", input);
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", `txt:${filter}:UTF8`, "--outdir", "/output", "/input.odt"]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}});
      assert.equal(result.exitCode, 0);
      assert.deepEqual(await readFuseFile(fs, "/output/input.txt"), encoder.encode(sample.expected));
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "output"]);
    } finally {await fs.destroy();}
  });
}

for (const [name, body, expected] of [
  ["nested spaces and literal content", '<text:span><text:s text:c="3"/>Café &amp; &lt;text:s/&gt;</text:span><text:s/>尾<text:s text:c="2"/>', "   Café & <text:s/> 尾  "],
  ["spaces only", '<text:s/><text:span><text:s text:c="2"/></text:span>', "   "],
  ["tabs and line boundaries", 'A<text:s/><text:tab/>B<text:line-break/><text:s text:c="2"/>C', "A \tB\n  C"],
  ["foreign controls", 'A<x:s xmlns:x="urn:other"/>B', "AB"],
  ["bounded count", 'A<text:s text:c="16384"/>B', `A${" ".repeat(16384)}B`],
] as const) it(`preserves encoded ODT ${name} in the synchronous API`, () => {
  const input = document(body), files = new Map([["/input.odt", input.slice()]]);
  const result = runSofficeCliSync(["--convert-to", "txt:Text (encoded):UTF8", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.txt"), encoder.encode(`\uFEFF${expected}\n`));
  assert.deepEqual(files.get("/input.odt"), input);
});

it("rejects invalid or over-limit explicit counts without changing input or output", () => {
  for (const count of ["0", "-1", "1.5", "NaN", "Infinity", "16385", "9007199254740992"]) {
    const input = document(`A<text:s text:c="${count}"/>B`), previous = encoder.encode("previous TXT");
    const files = new Map([["/input.odt", input.slice()], ["/input.txt", previous.slice()]]);
    const result = runSofficeCliSync(["--convert-to", "txt:Text (encoded):UTF8", "/input.odt"], files);
    assert.equal(result.exitCode, 1, count);
    assert.ok(result.stderr.includes("ODF space count exceeds limit"), result.stderr);
    assert.deepEqual([...files], [["/input.odt", input], ["/input.txt", previous]]);
  }
});

for (const mode of ["cancel", "output-limit"] as const) it(`keeps counted-space output atomic on ${mode}`, async () => {
  const input = document('A<text:s text:c="16384"/>B'), previous = encoder.encode("previous TXT");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.txt", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "txt:Text (encoded):UTF8", "/input.odt"], {
      filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 100} : {},
      inputBudget: {check() {if (mode === "cancel") controller.abort();}}, stdout: {async write() {}}, stderr: {async write() {}}
    }));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.txt"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.txt"]);
  } finally {await fs.destroy();}
});
