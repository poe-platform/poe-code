import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import reference from "./fixtures/odt-ruby-txt/reference.json" with { type: "json" };

const encoder = new TextEncoder();
const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/odt-ruby-txt/${name}.odt`, import.meta.url)));
const document = (body: string) => createStoredZipArchive({"content.xml": encoder.encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:text>${body}</office:text></office:body></office:document-content>`)});

async function convert(input: Uint8Array, route: "command" | "file" | "bytes" | "sync" = "command") {
  const original = input.slice(), args = ["--headless", "--convert-to", "txt", "--outdir", "/output", "/input.odt"];
  if (route === "bytes" || route === "sync") {
    const files = new Map([["/input.odt", input]]);
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.odt"), original);
    return files.get("/output/input.txt");
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); }}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) :
      await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "output"]);
    return await readFuseFile(fs, "/output/input.txt");
  } finally { await fs.destroy(); }
}

for (const route of ["command", "sync"] as const)
for (const {name, inputSha256, outputSha256, expected} of reference.cases) it(`matches recorded ODT ruby TXT: ${name} (${route})`, async () => {
  const input = await fixture(name), output = encoder.encode(expected);
  assert.equal(createHash("sha256").update(input).digest("hex"), inputSha256);
  assert.equal(createHash("sha256").update(output).digest("hex"), outputSha256);
  assert.deepEqual(await convert(input, route), output);
});

for (const route of ["file", "bytes"] as const) it(`omits paired ODT ruby annotations through ${route}`, async () => {
  assert.deepEqual(await convert(await fixture("pair"), route), encoder.encode(reference.cases.find(value => value.name === "pair")!.expected));
});

it("preserves base spans and whitespace independently of annotation content", async () => {
  for (const annotation of ["hint", "read", `<text:span>${"hint".repeat(5000)}</text:span><text:s text:c="3"/><text:tab/><text:line-break/>`]) {
    const body = `<text:p>Before <text:ruby><text:ruby-base><text:span>Ba</text:span><text:span>se</text:span><text:s/></text:ruby-base><text:ruby-text>${annotation}</text:ruby-text></text:ruby>between <text:ruby><text:ruby-base>Other</text:ruby-base><text:ruby-text>note</text:ruby-text></text:ruby> after Basehint hint</text:p>`;
    assert.deepEqual(await convert(document(body)), encoder.encode("\uFEFFBefore Base between Other after Basehint hint\n"));
  }
  assert.deepEqual(await convert(document('<text:p><text:ruby><text:ruby-base>Base</text:ruby-base><text:ruby-text/></text:ruby> after</text:p>')), encoder.encode("\uFEFFBase after\n"));
});

for (const mode of ["cancel", "output-limit"] as const) it(`keeps ODT ruby TXT atomic and cleans up on ${mode}`, async () => {
  const input = await fixture("pair"), previous = encoder.encode("previous TXT");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.txt", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "txt", "/input.odt"], {
      filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 10} : {},
      inputBudget: {check() { if (mode === "cancel") controller.abort(); }}, stdout: {async write() {}}, stderr: {async write() {}}
    }));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.txt"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.txt"]);
  } finally { await fs.destroy(); }
});
