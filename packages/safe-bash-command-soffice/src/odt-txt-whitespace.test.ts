import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli } from "./index.js";
import reference from "./fixtures/odt-txt-whitespace.json" with { type: "json" };

const encoder = new TextEncoder();
const document = (body: string) => createStoredZipArchive({"content.xml": encoder.encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:text>${body}</office:text></office:body></office:document-content>`)});

async function convert(input: Uint8Array, route: "command" | "file" | "bytes") {
  const args = ["--headless", "--convert-to", "txt", "--outdir", "/output", "/input.odt"];
  if (route === "bytes") {
    const files = new Map([["/input.odt", input.slice()]]);
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.odt"), input);
    return files.get("/output/input.txt");
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); }}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) :
      await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "output"]);
    return await readFuseFile(fs, "/output/input.txt");
  } finally { await fs.destroy(); }
}

for (const {name, body, expected} of reference.cases) it(`matches recorded ODT TXT whitespace: ${name}`, async () => {
  assert.deepEqual(await convert(document(body), "command"), encoder.encode(expected));
});

for (const route of ["file", "bytes"] as const) it(`collapses ODT lexical whitespace through ${route}`, async () => {
  const {body, expected} = reference.cases.find(value => value.name === "split")!;
  assert.deepEqual(await convert(document(body), route), encoder.encode(expected));
});

it("preserves explicit spaces, tabs and breaks alongside lexical whitespace across chunks and spans", async () => {
  const body = `<text:p>  Before ${" \r\n\t".repeat(5000)}<text:span>  After</text:span>  <text:s text:c="3"/>  B<text:tab/>  C<text:line-break/>  D  </text:p><text:p><text:s/>E<text:s text:c="2"/></text:p>`;
  assert.deepEqual(await convert(document(body), "command"), encoder.encode("\uFEFFBefore After     B\t C\n D\n E  \n"));
});

for (const mode of ["cancel", "output-limit"] as const) it(`keeps files atomic and cleans up ODT whitespace on ${mode}`, async () => {
  const input = document(reference.cases[1]!.body), previous = encoder.encode("previous TXT");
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
