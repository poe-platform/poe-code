import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/odt-encoded-paragraphs.json" with {type: "json"};

const encoder = new TextEncoder();

// Exact ODT archives and UTF8 outputs recorded with LibreOffice WASM 2.7.2.
for (const sample of reference.cases) {
  for (const route of ["command", "sync", "bytes", "file"] as const) {
    if ((route === "bytes" || route === "file") && sample.name !== "two-empty") continue;
    it(`preserves encoded ODT ${sample.name} paragraph boundaries (${route})`, async () => {
      const input = new Uint8Array(Buffer.from(sample.inputBase64, "base64"));
      assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
      const args = ["--convert-to", "txt:Text (encoded):UTF8", "--outdir", "/output", "/input.odt"];
      if (route === "sync" || route === "bytes") {
        const files = new Map([["/input.odt", input.slice()]]);
        const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.deepEqual(files.get("/input.odt"), input);
        assert.deepEqual(files.get("/output/input.txt"), encoder.encode(sample.expected));
        return;
      }
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/input.odt", input);
        const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
        const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) :
          await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
        assert.equal(result.exitCode, 0);
        assert.deepEqual(await readFuseFile(fs, "/output/input.txt"), encoder.encode(sample.expected));
        assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
        assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "output"]);
      } finally {await fs.destroy();}
    });
  }

  for (const filter of ["txt", "txt:Text:UTF8"]) it(`keeps ordinary ODT ${sample.name} output (${filter})`, async () => {
    const files = new Map([["/input.odt", new Uint8Array(Buffer.from(sample.inputBase64, "base64"))]]);
    const result = await runSofficeCli(["--convert-to", filter, "/input.odt"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.txt"), encoder.encode(sample.expected));
  });
}

for (const [option, delimiter] of [["CRLF", "\r\n"], ["CR", "\r"]] as const) it(`uses the configured ${option} paragraph delimiter`, () => {
  const sample = reference.cases[2]!;
  const files = new Map([["/input.odt", new Uint8Array(Buffer.from(sample.inputBase64, "base64"))]]);
  const result = runSofficeCliSync(["--convert-to", `txt:Text (encoded):UTF8,${option}`, "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.txt"), encoder.encode(sample.expected.replaceAll("\n", delimiter)));
});

for (const mode of ["cancel", "output-limit"] as const) it(`keeps encoded ODT output atomic on ${mode}`, async () => {
  const input = new Uint8Array(Buffer.from(reference.cases[2]!.inputBase64, "base64")), previous = encoder.encode("previous TXT");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.txt", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "txt:Text (encoded):UTF8", "/input.odt"], {
      filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 10} : {},
      inputBudget: {check() {if (mode === "cancel") controller.abort();}}, stdout: {async write() {}}, stderr: {async write() {}}
    }));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.txt"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.txt"]);
  } finally {await fs.destroy();}
});
