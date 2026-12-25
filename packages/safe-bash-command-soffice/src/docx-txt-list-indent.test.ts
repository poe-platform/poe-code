import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-list-indent/reference.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-list-indent/${name}.docx`, import.meta.url)));
const args = ["--headless", "--convert-to", "txt:Text:UTF8", "--outdir", "/output", "/input.docx"];

for (const sample of reference.cases) it(`indents recorded DOCX TXT lists by level: ${sample.name}`, async () => {
  const input = fixture(sample.name), fs = createMemoryFuseFileSystem();
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/output/input.txt"), encode(sample.expected));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  } finally {await fs.destroy();}
});

for (const route of ["file", "async", "sync"] as const) it(`retains nested TXT indentation through the ${route} API`, async t => {
  const sample = reference.cases.find(sample => sample.name === "docx-numbered-nested")!, input = fixture(sample.name);
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384, `unbounded write: ${bytes.length}`);
    return write.call(this, position, bytes);
  });
  if (route === "async" || route === "sync") {
    const files = new Map([["/input.docx", input.slice()]]);
    const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/output/input.txt"), encode(sample.expected));
    assert.deepEqual(files.get("/input.docx"), input);
  } else {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.docx", input);
      const result = await runSofficeFileCli(args, {filesystem: fs,
        stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
      assert.equal(result.exitCode, 0);
      assert.deepEqual(await readFuseFile(fs, "/output/input.txt"), encode(sample.expected));
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
      assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)), ["input.txt"]);
    } finally {await fs.destroy();}
  }
});

// Pre-change controls from this implementation, not additional WASM measurements.
for (const [format, expected] of Object.entries({
  pdf: "9696894e0c954c88a953a53cb9dbb6ee03f328b0baf93575ad9f7c0d1e1f0002",
  html: "751e6fc211c22b772d3b95f0e5d200230f2377dd2d5d87dec84cbcdffd0631e5",
  md: "7f17c414dd4988b8bd1110b061a3815f97fb734623757efc35ba827e41a70b8a"
})) it(`preserves nested list ${format} output`, async () => {
  const input = fixture("docx-numbered-nested"), files = new Map([["/input.docx", input.slice()]]);
  const result = await runSofficeCli(["--convert-to", format, "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(createHash("sha256").update(files.get(`/input.${format}`)!).digest("hex"), expected);
  assert.deepEqual(files.get("/input.docx"), input);
});

for (const mode of ["cancel", "output-limit"] as const) it(`keeps indented TXT output atomic on ${mode}`, async () => {
  const input = fixture("docx-numbered-nested"), previous = encode("previous TXT");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.txt", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "txt:Text:UTF8", "/input.docx"], {
      filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 20} : {},
      inputBudget: {check() {if (mode === "cancel") controller.abort();}}, stdout: {async write() {}}, stderr: {async write() {}}
    }));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.txt"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.txt"]);
  } finally {await fs.destroy();}
});
