import { expect, it } from "vitest";
import { wavAst, type MediaProbeText, type MediaAstPlugin } from "@poe-code/mp4-ast";
import { encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, formatFfprobeSourceChunks } from "./media.js";
import { StringValidation } from "./string-validation.js";

const bytes = encodeWav({ sampleRate: 8000, channels: [new Float64Array(1)] });
const base = wavAst().probe(bytes);
const options = { printFormat: "json", showStreams: false, showFormat: false, showPackets: false,
  showFrames: false, showChapters: false, showPrograms: false, showEntries: "stream_tags:format_tags" };
const malformed = "a\udcffb";

for (const source of [false, true]) for (const mode of ["fail", "replace", "ignore"]) {
  it(`validates stream and format tag keys and values: ${mode}, source=${source}`, async () => {
    const field = (value: string): string | MediaProbeText => source
      ? { kind: "text", *chunks() { for (let i = 0; i < value.length; i++) yield value[i]!; } } : value;
    const tags = { title: field(malformed), [malformed]: field("valid"), valid: field("é𐃿�") };
    const originalTitle = tags.title;
    const probe = { ...base, streams: [{ ...base.streams[0]!, tags }], format: { ...base.format, tags } };
    const opts = { ...options, printFormat: `json=sv=${mode}:svr=?` };
    const validation = new StringValidation(opts.printFormat);
    let output = "";
    for await (const part of formatFfprobeSourceChunks(probe, opts, undefined, undefined, validation)) output += part;
    const expected = mode === "fail" ? { valid: "é𐃿�" }
      : { title: mode === "replace" ? "a?b" : malformed, [mode === "replace" ? "a?b" : malformed]: "valid", valid: "é𐃿�" };
    expect(JSON.parse(output)).toEqual({ streams: [{ tags: expected }], format: { tags: expected } });
    expect(validation.failed).toBe(mode === "fail");
    expect(tags.title).toBe(originalTitle);
  });
}

it("selects original tag names before replacing malformed keys", async () => {
  let output = "";
  for await (const part of formatFfprobeSourceChunks({ ...base, streams: [{ ...base.streams[0]!, tags: { [malformed]: "value" } }] },
    { ...options, printFormat: "json=sv=replace:svr=?", showEntries: `stream_tags=${malformed}` })) output += part;
  expect(JSON.parse(output)).toEqual({ streams: [{ tags: { "a?b": "value" } }] });
});

it("does not validate excluded tags or unselected streams", async () => {
  const hidden: MediaProbeText = { kind: "text", chunks() { throw new Error("excluded text read"); } };
  const streams = [{ ...base.streams[0]!, index: 0, tags: { title: hidden } },
    { ...base.streams[0]!, index: 1, tags: { title: "valid", hidden } }];
  let output = "";
  for await (const part of formatFfprobeSourceChunks({ ...base, streams },
    { ...options, printFormat: "json=sv=fail", selectStreams: "a:1", showEntries: "stream_tags=title" })) output += part;
  expect(JSON.parse(output)).toEqual({ streams: [{ tags: { title: "valid" } }] });
});

for (const writer of ["default", "compact", "csv", "flat", "ini", "xml"]) {
  it(`replaces stream metadata through the ${writer} writer`, async () => {
    let output = "";
    for await (const part of formatFfprobeSourceChunks({ ...base, streams: [{ ...base.streams[0]!, tags: { title: malformed } }] },
      { ...options, printFormat: `${writer}=sv=replace:svr=?`, showEntries: "stream_tags=title" })) output += part;
    expect(output).toContain("a?b");
    expect(output).not.toContain(malformed);
  });
}

for (const mode of ["read", "cancel"]) it(`retires text and stream iterators on validation ${mode} failure`, async () => {
  const controller = new AbortController();
  let textClosed = 0, streamsClosed = 0;
  const primary = new Error(`${mode} failed`);
  const title: MediaProbeText = { kind: "text", chunks() { return { [Symbol.asyncIterator]() { return {
    async next() {
      if (mode === "read") throw primary;
      controller.abort(primary);
      return { done: false as const, value: "valid" };
    },
    async return() { textClosed++; throw new Error("cleanup failed"); }
  }; } }; } };
  const streams = (async function* () {
    try { yield { ...base.streams[0]!, tags: { title } }; } finally { streamsClosed++; }
  })();
  await expect((async () => {
    for await (const part of formatFfprobeSourceChunks({ ...base, streams },
      { ...options, printFormat: "json=sv=fail", showEntries: "stream_tags=title" }, undefined, controller.signal)) void part;
  })()).rejects.toBe(primary);
  expect(textClosed).toBe(1);
  expect(streamsClosed).toBe(1);
});

it("keeps replacement output bounded and closes text when the consumer stops", async () => {
  let reads = 0, retired = 0;
  const title: MediaProbeText = { kind: "text", async *chunks() {
    try { reads++; yield "x".repeat(65536) + malformed; reads++; yield "unread"; } finally { retired++; }
  } };
  const parts = formatFfprobeSourceChunks({ ...base, streams: [{ ...base.streams[0]!, tags: { title } }] },
    { ...options, printFormat: "json=sv=replace:svr=?", showEntries: "stream_tags=title" });
  for await (const part of parts) {
    expect(part.length).toBeLessThanOrEqual(1024);
    if (part.includes("x")) break;
  }
  expect(reads).toBe(1);
  expect(retired).toBe(1);
});

for (const mode of ["fail", "limit"]) it(`returns exit 1 and retires text and plugin backing on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.wav", bytes);
  let retired = 0, closed = 0, reads = 0, output = "", diagnostic = "";
  const title: MediaProbeText = { kind: "text", async *chunks() {
    try { reads++; yield mode === "fail" ? malformed : "x".repeat(65536); reads++; yield "unread"; } finally { retired++; }
  } };
  const plugin: MediaAstPlugin = { ...wavAst(), async probeRecords() {
    return { ...base, streams: [{ ...base.streams[0]!, tags: { title } }], async close() { closed++; } };
  } };
  const result = await createFfprobeCommand({ asts: [plugin], limits: mode === "limit" ? { maxOutputBytes: 2048 } : {} }).execute({ command: "ffprobe",
    ...createCommandArguments(["-of", `json=sv=${mode === "fail" ? "fail" : "replace"}`, "-show_entries", "stream_tags=title", "/input.wav"]),
    cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(chunk) { expect(closed).toBe(1); output += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
  });
  expect(result.exitCode).toBe(1);
  if (mode === "fail") expect(JSON.parse(output)).toEqual({ streams: [{ tags: {} }] });
  else expect(output).toBe("");
  expect(diagnostic).toContain(mode === "fail" ? "Invalid UTF-8" : "maxOutputBytes");
  expect(reads).toBe(1);
  expect(retired).toBe(1);
  expect(closed).toBe(1);
});
