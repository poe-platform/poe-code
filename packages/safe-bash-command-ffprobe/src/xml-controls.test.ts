import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { MediaBudgetTracker, wavAst } from "@poe-code/mp4-ast";
import { encodeWav } from "@poe-code/audio-ast";
import { createFfprobeCommand, evalSyncFfprobe, formatFfprobeResult, formatFfprobeSourceChunks } from "./media.js";
import { StringValidation } from "./string-validation.js";
import { formatProbeText } from "./probe-text.js";

// Recorded FFprobe 7.0.2 output; retain the exact FLAC inputs, including padding.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/xml-controls.json.gz", import.meta.url))).toString()) as {
  name: string; args: string[]; inputHex: string; native: string; status: number;
}[];

it.each(cases)("matches native XML control validation, case $name", async ({ args, inputHex, native, status }) => {
  const bytes = Uint8Array.from(Buffer.from(inputHex, "hex"));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.flac", bytes);
  let stdout = "", stderr = "";
  const result = await createFfprobeCommand({ limits: {
    maxInputBytes: bytes.length, maxOutputBytes: 4096, maxMemoryBytes: 8 * 1024 * 1024, maxCpuMs: 1000
  } }).execute({
    command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
    signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
  });
  expect(result.exitCode, stderr).toBe(status);
  expect(stdout).toBe(native);
  if (status === 0) expect(stderr).toBe("");
  else expect(stderr).toContain("Invalid UTF-8");
});

it.each(cases.filter(({ args }) => args.includes("xml")))("validates synchronous XML metadata, case $name", ({ args, inputHex, native }) => {
  const bytes = Uint8Array.from(Buffer.from(inputHex, "hex"));
  expect(evalSyncFfprobe(undefined, args, () => bytes)).toBe(native);
});

it.each(["xml", "json"])("preserves valid %s text and applies its character rules", async writer => {
  const invalid = "\u0001\b\v\f\u001f\ufffe\uffff";
  const valid = "\t\n\r ordinary <&\"' 日本 😀\u007f\u0085\ufffd";
  const validation = new StringValidation(writer);
  const expected = (writer === "xml" ? "�".repeat(invalid.length) : invalid) + valid;
  expect(validation.replace(invalid + valid)).toBe(expected);
  let output = "";
  for await (const part of validation.text(function* () { yield invalid; yield valid; })) output += part;
  expect(output).toBe(expected);
  const failing = new StringValidation(`${writer}=sv=fail`);
  expect(await failing.accepts(invalid)).toBe(writer !== "xml");
  expect(await failing.accepts(valid)).toBe(true);
});

it("validates metadata keys and streamed values with the same policy as synchronous XML", async () => {
  const options = { printFormat: "xml", showStreams: true, showFormat: false, showChapters: false,
    showPackets: false, showFrames: false, showPrograms: false, showEntries: "stream_tags" };
  const tags = { "ti\btle": "a\fb\vc\t😀" };
  const base = wavAst().probe(encodeWav({ sampleRate: 8000, channels: [new Float64Array(1)] }));
  const probe = { ...base, streams: [{ ...base.streams[0]!, tags }] };
  const expected = '<?xml version="1.0" encoding="UTF-8"?>\n<ffprobe>\n    <streams>\n        <stream >\n            <tags>\n                <tag key="ti�tle" value="a�b�c\t😀"/>\n            </tags>\n        </stream>\n    </streams>\n</ffprobe>\n';
  expect(formatFfprobeResult(probe, options)).toBe(expected);
  let output = "";
  for await (const part of formatFfprobeSourceChunks({ ...probe, streams: [{ ...base.streams[0]!, tags: {
    "ti\btle": { kind: "text", *chunks() { yield "a\fb"; yield "\vc\t" + "😀".slice(0, 1); yield "😀".slice(1); } }
  } }] }, options)) output += part;
  expect(output).toBe(expected);
  expect(probe.streams[0]!.tags).toEqual(tags);
});

it("bounds XML replacement expansion and releases memory when its output is stopped", async () => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 32768 });
  const validation = new StringValidation("xml=svr=" + "x".repeat(8192), budget);
  let reads = 0, closed = false;
  const output = formatProbeText({ mode: "xml", text: { kind: "text", chunks: () => validation.text(async function* () {
    try { reads++; yield "\b\f"; reads++; yield "unread"; } finally { closed = true; }
  }) } }, undefined, budget);
  expect((await output.next()).value).toBe("x".repeat(1024));
  expect(reads).toBe(1);
  expect(budget.getStats().currentMemoryBytes).toBeGreaterThan(0);
  await output.return(undefined);
  expect(closed).toBe(true);
  expect(budget.getStats().currentMemoryBytes).toBe(0);
});
