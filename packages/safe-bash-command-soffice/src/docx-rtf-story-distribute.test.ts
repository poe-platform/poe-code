import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {tokenizeRtf} from "safe-bash-command-unrtf";
import {createSofficeCommand, runSofficeFileCli} from "./index.js";

// Matbee LibreOffice WASM 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0:
// both target paragraphs use qd, including their final lines; Reset uses ql.
// Source fixtures and controls are recorded from the same conversion campaign.
const target = "Alpha beta gamma delta epsilon zeta eta theta.";
async function source(story: string, inherited: boolean) {
  return new Uint8Array(await readFile(new URL(`./fixtures/docx-story-distribute/story-alignment-${story}-Courier-New-${inherited ? "inherited-" : ""}distribute.docx`, import.meta.url)));
}
async function paragraphs(bytes: Uint8Array) {
  const result: {story: string; alignment: string; text: string; size: number; font: number; color: number}[] = [];
  const groups: {story: string; size: number; font: number; color: number}[] = [];
  let formatting = {size: 0, font: 0, color: 0};
  let story = "body", current: typeof result[number] | undefined;
  for await (const token of tokenizeRtf(toByteSource(bytes), {signal: new AbortController().signal})) {
    if (token.kind === "open") groups.push({story, ...formatting});
    if (token.kind === "close") {const {story: previousStory, ...previousFormatting} = groups.pop()!; story = previousStory; formatting = previousFormatting;}
    if (token.kind === "byte" && current && token.byte !== 10 && token.byte !== 13) {
      current.text += String.fromCharCode(token.byte);
      Object.assign(current, {size: formatting.size, font: formatting.font, color: formatting.color});
    }
    if (token.kind !== "control") continue;
    if (token.name === "header" || token.name === "footer") story = token.name;
    if (token.name === "pard") current = {story, alignment: "ql", text: "", size: 0, font: 0, color: 0};
    if (token.name === "plain") formatting = {size: 0, font: 0, color: 0};
    if (token.name === "fs") formatting.size = token.parameter!;
    if (token.name === "f") formatting.font = token.parameter!;
    if (token.name === "cf") formatting.color = token.parameter!;
    if (!current) continue;
    if (["ql", "qc", "qr", "qj", "qd"].includes(token.name)) current.alignment = token.name;
    if (token.name === "par") {result.push(current); current = undefined;}
  }
  return result;
}
for (const story of ["header", "footer"] as const)
for (const inherited of [false, true]) it(`retains distributed ${story} RTF paragraphs and left resets, inherited=${inherited}`, async () => {
  const input = await source(story, inherited), original = input.slice(), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "rtf", "/input.docx"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, stderr);
    const output = await readFuseFile(fs, "/input.rtf"), rtf = new TextDecoder().decode(output);
    assert.deepEqual(await paragraphs(output), [
      ...[target, "Reset", target].map((text, index) => ({story, alignment: index === 1 ? "ql" : "qd", text, size: 24, font: 2, color: 2})),
      ...["Body before", "Body after"].map(text => ({story: "body", alignment: "ql", text, size: 24, font: 2, color: 1}))
    ]);
    assert.ok(rtf.includes("\\f2\\fnil Courier New;"));
    assert.ok(rtf.includes("\\red52\\green102\\blue163;"));
    assert.ok(!rtf.slice(rtf.indexOf("{\\stylesheet"), rtf.indexOf(`{\\${story}`)).includes("\\qd"), "distribution stays paragraph-local");
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
  } finally {await fs.destroy();}
});
it("retains distributed alignment through the file API", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", await source("header", true));
    const result = await runSofficeFileCli(["--convert-to", "rtf", "/input.docx"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual((await paragraphs(await readFuseFile(fs, "/input.rtf"))).map(p => p.alignment), ["qd", "ql", "qd", "ql", "ql"]);
  } finally {await fs.destroy();}
});
for (const failure of ["input limit", "output limit", "cancel publication"] as const)
it(`keeps distributed RTF source and existing output intact on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = await source("footer", true), previous = new TextEncoder().encode("Previous RTF");
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.rtf", previous);
    const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
    let stderr = "";
    const operation = command.execute({command: "soffice", cwd: "/", env: {},
      fs: {...fs, async publish(...args) {controller.abort(); return fs.publish!(...args);}},
      ...createCommandArguments(["--convert-to", "rtf", "/input.docx"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    if (failure === "output limit") {
      assert.equal((await operation).exitCode, 1);
      assert.ok(stderr.includes("outputBytes limit exceeded"), stderr);
    }
    else await assert.rejects(async () => await operation, error => error instanceof Error && (failure === "cancel publication" ? error.name === "AbortError" : error.message.includes("limit")));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
  } finally {await fs.destroy();}
});
