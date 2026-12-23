import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {extractRtf} from "safe-bash-command-unrtf";
import {createSofficeCommand, runSofficeCli, runSofficeFileCli} from "./index.js";
import recorded from "./fixtures/docx-rtf-body-distribute/reference.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-rtf-body-distribute/${name}.docx`, import.meta.url)));
const args = ["--headless", "--convert-to", "rtf", "/input.docx"];
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};

// Inspect effective paragraph alignment and run formatting with the independent
// published RTF decoder, including grouped runs and paragraph resets.
async function inspect(bytes: Uint8Array) {
  let state = {alignment: "ql", font: 0, size: 24, color: 0};
  const stack: typeof state[] = [], fonts = new Map<number, string>(), colors = new Map<number, string | undefined>();
  const runs: {text: string; alignment: string; font: string | undefined; size: number; color: string | undefined}[] = [];
  let boundary = true;
  for await (const event of extractRtf(toByteSource(bytes), {signal: new AbortController().signal})) {
    if (event.kind === "open") stack.push({...state});
    else if (event.kind === "close") state = stack.pop()!;
    else if (event.kind === "font") fonts.set(event.font.id, event.font.name);
    else if (event.kind === "color") colors.set(event.index, event.rgb);
    else if (event.kind === "control") {
      if (event.name === "pard") state.alignment = "ql";
      else if (["ql", "qr", "qc", "qj", "qd"].includes(event.name)) state.alignment = event.name;
      else if (event.name === "f") state.font = event.parameter!;
      else if (event.name === "fs") state.size = event.parameter!;
      else if (event.name === "cf") state.color = event.parameter!;
    } else if (event.kind === "text") {
      if (event.boundary) {boundary = true; continue;}
      const run = {text: event.text, alignment: state.alignment, font: fonts.get(state.font), size: state.size, color: colors.get(state.color)}, previous = runs.at(-1);
      if (!boundary && previous && previous.alignment === run.alignment && previous.font === run.font && previous.size === run.size && previous.color === run.color) previous.text += run.text;
      else runs.push(run);
      boundary = false;
    }
  }
  return runs;
}

for (const sample of recorded.cases) it(`preserves recorded WASM body RTF alignment, text and formatting: ${sample.name}`, async () => {
  const input = fixture(sample.name), original = input.slice(), fs = createMemoryFuseFileSystem();
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const expected = await inspect(encode(sample.rtf));
  assert.deepEqual(expected.map(run => run.alignment), [sample.name.includes("distribute") ? "qd" : sample.name.includes("both") ? "qj" : "ql", "ql", sample.name.includes("distribute") ? "qd" : sample.name.includes("both") ? "qj" : "ql"]);
  assert.deepEqual(expected.map(run => run.text), ["Alpha beta gamma delta epsilon zeta eta theta.", "Reset", "Alpha beta gamma delta epsilon zeta eta theta."]);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await inspect(await readFuseFile(fs, "/input.rtf")), expected);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
  } finally {await fs.destroy();}
});

it("preserves distributed body RTF through the file and async APIs", async () => {
  const sample = recorded.cases[1]!, input = fixture(sample.name), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    assert.equal((await runSofficeFileCli(args, {filesystem: fs, ...sinks})).exitCode, 0);
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    const output = await readFuseFile(fs, "/input.rtf");
    assert.deepEqual(files.get("/input.rtf"), output);
    assert.deepEqual(await inspect(output), await inspect(encode(sample.rtf)));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(files.get("/input.docx"), input);
  } finally {await fs.destroy();}
});

for (const failure of ["input limit", "output limit", "cancel publication"] as const)
it(`preserves source and previous RTF on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), input = fixture("distribute"), previous = encode("previous RTF");
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.rtf", previous);
    const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {},
      fs: {...fs, async publish(...parameters) {controller.abort(); return fs.publish!(...parameters);}},
      ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...sinks}),
    error => error instanceof Error && (failure === "cancel publication" ? error.name === "AbortError" : error.message.includes("limit")));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
  } finally {await fs.destroy();}
});
