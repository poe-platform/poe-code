import { expect, it, vi } from "vitest";
import { encodeWav, parseAudio } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./index.js";
import { evalSyncFfprobe } from "./media.js";
import { parseArguments, probe } from "./probe.js";
import { formatTaggedAudio } from "./tag-format.js";

const bytes = encodeWav({ sampleRate: 8000, channels: [new Float64Array(8)] });
const audio = parseAudio(bytes);
const tags = { count: 0, async *entries() {} };

async function execute(writer: string, explicit = false, input = bytes, maxOutputBytes?: number, entries = "stream=index") {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.wav", input);
  const read = vi.spyOn(fs, "open");
  let stdout = "", stderr = "";
  const result = await createFfprobeCommand({ limits: { maxOutputBytes } }).execute({
    command: "ffprobe", ...createCommandArguments([
      ...(explicit ? ["-f", "wav"] : []), "-of", writer, "-show_entries", entries, "/input.wav"
    ]), cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
  });
  return { ...result, stdout, stderr, reads: read.mock.calls.length };
}

// av_get_token retains a terminal backslash and accepts an unclosed single quote.
for (const [writer, expected] of [
  ["compact=s=\\:", "stream:index=0\n"],
  ["csv=s='|'", "stream|0\n"],
  ["flat=s=\\:", "streams:stream:0:index=0\n"],
  ["compact=s=\\'", "stream'index=0\n"],
  ["compact=s=\\", "stream\\index=0\n"],
  ["compact=s='|", "stream|index=0\n"],
  ["compact= 's' = ' ' : 'p' = '1' ", "stream index=0\n"],
  ["compact=s=\\ ", "stream index=0\n"],
  ["compact=s='='", "stream=index=0\n"],
  ["compact=s='|':item_sep=\\::p=0:print_section='1'", "stream:index=0\n"],
  ["compact=item_sep='|':s=\\::print_section=0:p='1'", "stream:index=0\n"],
  ["compact:s='|':", "stream|index=0\n"]
]) it(`decodes ${writer} consistently in media and qualified audio writers`, async () => {
  const args = ["-of", writer!, "-show_entries", "stream=index", "/input.wav"];
  for (const explicit of [false, true]) {
    const result = await execute(writer!, explicit);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdout).toBe(expected);
    expect(evalSyncFfprobe(undefined, [...(explicit ? ["-f", "wav"] : []), ...args], () => bytes)).toBe(expected);
  }
  expect(probe(bytes, args)).toBe(expected);
  let output = "";
  for await (const chunk of formatTaggedAudio(audio, bytes.length, args, tags)) output += chunk;
  expect(output).toBe(expected);
});

for (const writer of ["compact=s=''", "csv=s='é'", "compact=s='ab'", "compact=s", "compact==x", "compact=s=|::p=1", "compact=s=|:dangling"]) {
  it(`rejects ${writer} before reading media`, async () => {
    for (const explicit of [false, true]) {
      const result = await execute(writer, explicit);
      expect(result.exitCode).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.reads).toBe(0);
    }
    expect(() => parseArguments(["-of", writer, "/input.wav"])).toThrow();
    const read = vi.fn(() => bytes);
    expect(evalSyncFfprobe(undefined, ["-of", writer, "/input.wav"], read)).toBeUndefined();
    expect(read).not.toHaveBeenCalled();
  });
}

for (const explicit of [false, true]) {
  it(`decodes colon-bearing replacements and repeated aliases (${explicit ? "media" : "audio"})`, async () => {
    const input = encodeWav({ sampleRate: 8000, channels: [new Float64Array(8)] }, { tags: { title: "aXb" } });
    input[Buffer.from(input).indexOf("aXb") + 1] = 0xff;
    for (const options of [
      "sv=ignore:string_validation=replace:svr=old:string_validation_replacement='x:y'",
      "string_validation=ignore:sv=replace:string_validation_replacement=old:svr=x\\:y"
    ]) {
      const result = await execute(`json=${options}`, explicit, input, undefined, "format_tags=title");
      expect(result.exitCode, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout).format.tags.title).toBe("ax:yb");
    }
    const result = await execute(`json=svr='${'\\"'.repeat(100)}:':sv=replace`, explicit, input, 128, "format_tags=title");
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("maxOutputBytes");
    expect(Buffer.byteLength(result.stdout)).toBeLessThanOrEqual(128);
  });
}
