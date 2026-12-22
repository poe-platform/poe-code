import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import reference from "./fixtures/rtf-ruby-txt.json" with { type: "json" };

const encoder = new TextEncoder();
const content = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/rtf-docx-ruby/${name}.rtf`, import.meta.url)));

async function convert(input: Uint8Array, route: "command" | "file" | "bytes" | "sync" = "command") {
  const original = input.slice(), args = ["--headless", "--convert-to", "txt", "--outdir", "/output", "/input.rtf"];
  if (route === "bytes" || route === "sync") {
    const files = new Map([["/input.rtf", input]]);
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.rtf"), original);
    assert.deepEqual([...files.keys()].sort(), ["/input.rtf", "/output/input.txt"]);
    return content(files.get("/output/input.txt")!);
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { assert.fail(content(bytes)); }}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) :
      await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => content(entry.name)).sort(), ["input.rtf", "output"]);
    return content(await readFuseFile(fs, "/output/input.txt"));
  } finally { await fs.destroy(); }
}

// TextDecoder removes only the leading UTF-8 BOM; whitespace stays significant.
for (const route of ["command", "sync"] as const)
for (const {name, inputSha256, expected, outputSha256} of reference.cases) it(`matches recorded RTF ruby TXT: ${name} (${route})`, async () => {
  const input = await fixture(name), output = encoder.encode(expected);
  assert.equal(createHash("sha256").update(input).digest("hex"), inputSha256);
  assert.equal(createHash("sha256").update(output).digest("hex"), outputSha256);
  assert.equal(await convert(input, route), content(output));
});

for (const route of ["file", "bytes"] as const)
for (const name of ["pair-edited", "minimal-cached"]) it(`recovers RTF ruby TXT ${name} through ${route}`, async () => {
  const {expected} = reference.cases.find(value => value.name === name)!;
  assert.equal(await convert(await fixture(name), route), content(encoder.encode(expected)));
});

const field = (base: string, annotation = "hint", cached = "") => String.raw`{\field{\*\fldinst { EQ \\* jc0 \\* hps12 \\o(\\s\\up 11(${annotation}),${base})}}{\fldrslt ${cached}}}`;

for (const route of ["command", "sync"] as const) {
  it(`keeps ruby fields local and preserves unrelated cached text (${route})`, async () => {
    const input = String.raw`{\rtf1 Before ${field("Base")}{\*\unknown ${field("HIDDEN")}}{\field{\*\fldinst DATE}{\fldrslt TODAY}}${field("Other", "read", "{\\b STALE}")}{\field{\*\fldinst PAGE}{\fldrslt 99}} after Basehint}`;
    assert.equal(await convert(encoder.encode(input), route), "Before BaseTODAYOtherSTALE99 after Basehint\n");
  });

  it(`decodes ruby base escapes without exposing annotation text (${route})`, async () => {
    const input = String.raw`{\rtf1 Before ${field("{Ba}se\\u233?\\u-10179?\\u-8576?", "r\\u233?ad")} after}`;
    assert.equal(await convert(encoder.encode(input), route), "Before Baseé🚀 after\n");
  });

  it(`keeps unsupported and oversized EQ instructions opaque (${route})`, async () => {
    const unsupported = String.raw`{\field{\*\fldinst EQ \\f(1,2)}{\fldrslt FRACTION}}`;
    const input = String.raw`{\rtf1 ${unsupported}${field("Base", "hint,unsupported", "CACHE")}${field("Base", "h".repeat(65536), "LARGE")}${field("Other", "note")}}`;
    assert.equal(await convert(encoder.encode(input), route), "FRACTIONCACHELARGEOther\n");
  });
}

for (const mode of ["cancel", "output-limit"] as const) it(`keeps RTF ruby TXT atomic and cleans up on ${mode}`, async () => {
  const input = await fixture("pair"), previous = encoder.encode("previous TXT");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    await writeFuseFile(fs, "/input.txt", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "txt", "/input.rtf"], {
      filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 10} : {},
      inputBudget: {check() { if (mode === "cancel") controller.abort(); }}, stdout: {async write() {}}, stderr: {async write() {}}
    }));
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.txt"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => content(entry.name)).sort(), ["input.rtf", "input.txt"]);
  } finally { await fs.destroy(); }
});
