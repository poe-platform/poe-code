import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const input = new Uint8Array(await readFile(new URL("./fixtures/html-rtf/paragraphs.html", import.meta.url)));
const paragraphs = "Before after.\nSecond body paragraph.\n";

// Recorded LibreOffice WASM 24.8.8 (@matbee/libreoffice-converter 2.7.2)
// exports both ordinary paragraphs. Note fidelity is a separate conversion concern.
test("recorded HTML-to-RTF reference retains both paragraphs", async () => {
  const reference = new Uint8Array(await readFile(new URL("./fixtures/html-rtf/reference.rtf", import.meta.url)));
  assert.equal(runSofficeCliSync(["--cat", "/reference.rtf"], new Map([["/reference.rtf", reference]])).stdout, paragraphs);
});

for (const route of ["command", "file", "async"] as const) test(`exports ordinary HTML paragraphs to RTF (${route})`, async () => {
  const fs = createMemoryFuseFileSystem(), original = input.slice();
  const path = route === "file" ? "/input.HTM" : "/input.html";
  const args = ["--headless", "--convert-to", route === "file" ? "rtf:Rich Text Format" : "rtf", "--outdir", "/output", path];
  let diagnostic = "", message = "", output: Uint8Array;
  const stdout = {async write(bytes: Uint8Array) { message += decode(bytes); }};
  const stderr = {async write(bytes: Uint8Array) { diagnostic += decode(bytes); }};
  if (route === "async") {
    const files = new Map([[path, input]]);
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    message = result.stdout;
    assert.deepEqual(files.get(path), original);
    output = files.get("/output/input.rtf")!;
  } else {
    await writeFuseFile(fs, path, input);
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr
    });
    assert.equal(result.exitCode, 0, diagnostic);
    assert.equal(diagnostic, "");
    assert.deepEqual(await readFuseFile(fs, path), original);
    output = await readFuseFile(fs, "/output/input.rtf");
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), [path.slice(1), "output"].sort());
  }
  assert.ok(decode(output).startsWith("{\\rtf"));
  assert.ok(message.includes("using filter : Rich Text Format"), message);
  const reopened = runSofficeCliSync(["--cat", "/output.rtf"], new Map([["/output.rtf", output]]));
  assert.equal(reopened.exitCode, 0, reopened.stderr);
  assert.equal(reopened.stdout, paragraphs);
});

test("HTML-to-RTF keeps ordinary links, escaped characters and Unicode text", async () => {
  const files = new Map([["/input.html", encode('<p>Before <a href="https://example.com/">ordinary link</a> &amp; café 😀 {braces} \\ slash.</p><p>After.</p>')]]);
  const result = await runSofficeCli(["--convert-to", "rtf", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const rtf = files.get("/input.rtf")!;
  assert.ok(decode(rtf).includes('HYPERLINK "https://example.com/"'));
  assert.equal(runSofficeCliSync(["--cat", "/input.rtf"], files).stdout, "Before ordinary link & café 😀 {braces} \\ slash.\nAfter.\n");
});

test("HTML-to-RTF paragraphs survive editable and PDF rereads", async () => {
  const files = new Map([["/input.html", input]]);
  assert.equal((await runSofficeCli(["--convert-to", "rtf", "/input.html"], files)).exitCode, 0);
  for (const format of ["docx", "pdf"]) {
    const result = runSofficeCliSync(["--convert-to", format, "/input.rtf"], files);
    assert.equal(result.exitCode, 0, result.stderr);
  }
  const text = await runSofficeCli(["--cat", "/input.docx"], files);
  assert.equal(text.exitCode, 0, text.stderr);
  assert.equal(text.stdout, "\uFEFF" + paragraphs);
  assert.equal(PdfDocument.load(files.get("/input.pdf")!).extractText(), paragraphs.trimEnd());
});

test("HTML-to-RTF keeps unsupported filters distinct from the synchronous API boundary", async () => {
  const files = new Map([["/input.html", input]]);
  for (const filter of ["rtf:Unknown", "unknown"]) {
    const result = await runSofficeCli(["--convert-to", filter, "/input.html"], files);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("no export filter"), result.stderr);
  }
  const sync = runSofficeCliSync(["--convert-to", "rtf", "/input.html"], files);
  assert.equal(sync.exitCode, 1);
  assert.equal(sync.stderr, "Error: RTF conversion requires the asynchronous runSofficeCli API\n");
  assert.deepEqual([...files.keys()], ["/input.html"]);
});

for (const failure of ["input limit", "output limit", "cancellation"] as const) test(`HTML-to-RTF preserves existing files on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), saved = encode("previous output");
  await writeFuseFile(fs, "/input.html", input);
  await writeFuseFile(fs, "/input.rtf", saved);
  const operation = runSofficeFileCli(["--convert-to", "rtf", "/input.html"], {
    filesystem: fs, signal: controller.signal,
    limits: failure === "input limit" ? {maxInputBytes: input.length - 1} : failure === "output limit" ? {maxOutputBytes: 10} : {},
    inputBudget: {check() {if (failure === "cancellation") controller.abort();}},
    stdout: {async write() {}}, stderr: {async write() {}}
  });
  await assert.rejects(operation, failure === "cancellation" ? {name: "AbortError"} : /byte limit exceeded/);
  assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), saved);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.html", "input.rtf"]);
});
