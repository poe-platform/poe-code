import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-encoded-numbering.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
// List indentation is independently tracked; retain the BOM, labels and all body text.
const samples = reference.cases.map(sample => ({...sample,
  input: new Uint8Array(Buffer.from(sample.inputBase64, "base64")),
  expected: encode("\uFEFF" + sample.wasmText.slice(1).split("\n").map(line => line.trimStart()).join("\n"))
}));

async function convert(input: Uint8Array, route: "command" | "file" | "async" | "sync", filter = "Text (encoded)") {
  const args = ["--headless", "--convert-to", `txt:${filter}:UTF8`, "--outdir", "/output", "/input.docx"];
  if (route === "sync" || route === "async") {
    const files = new Map([["/input.docx", input.slice()]]);
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.docx"), input);
    return files.get("/output/input.txt")!;
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) :
      await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "output"]);
    return await readFuseFile(fs, "/output/input.txt");
  } finally {await fs.destroy();}
}

for (const sample of samples) it(`retains recorded DOCX numbered labels in encoded TXT: ${sample.name}`, async () => {
  assert.equal(createHash("sha256").update(sample.input).digest("hex"), sample.inputSHA256);
  assert.deepEqual(await convert(sample.input, "command"), sample.expected);
  assert.deepEqual(await convert(sample.input, "command", "Text"), sample.expected);
});

for (const route of ["file", "async", "sync"] as const) it(`retains nested labels and outer continuation through the ${route} API`, async () => {
  const sample = samples[2]!;
  assert.deepEqual(await convert(sample.input, route), sample.expected);
});

it("applies encoded line endings after rendering numbered labels", () => {
  const sample = samples[0]!, files = new Map([["/input.docx", sample.input.slice()]]);
  const result = runSofficeCliSync(["--convert-to", "txt:Text (encoded):UTF8,CRLF", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const expected = new TextDecoder("utf-8", {ignoreBOM: true}).decode(sample.expected).split("\n").join("\r\n");
  assert.deepEqual(files.get("/input.txt"), encode(expected));
  assert.deepEqual(files.get("/input.docx"), sample.input);
});

for (const mode of ["cancel", "input-limit", "output-limit"] as const) it(`keeps numbered encoded DOCX output atomic on ${mode}`, async () => {
  const input = samples[0]!.input, previous = encode("previous TXT");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.txt", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "txt:Text (encoded):UTF8", "/input.docx"], {
      filesystem: fs, signal: controller.signal,
      limits: mode === "output-limit" ? {maxOutputBytes: 10} : mode === "input-limit" ? {maxInputBytes: input.length - 1} : {},
      inputBudget: {check() {if (mode === "cancel") controller.abort();}}, stdout: {async write() {}}, stderr: {async write() {}}
    }));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.txt"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.txt"]);
  } finally {await fs.destroy();}
});
