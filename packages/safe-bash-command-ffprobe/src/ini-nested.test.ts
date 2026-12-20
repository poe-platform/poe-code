import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import { iniSection } from "./probe-text.js";

async function run(args: string[], input?: Uint8Array, maxOutputBytes?: number) {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  try {
    const result = await createFfprobeCommand({ limits: { maxOutputBytes } }).execute({
      command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() { if (input) yield input; else throw new Error("unexpected input read"); } },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    return { ...result, stdout, stderr };
  } finally { await fs.destroy(); }
}

// First yuv420p descriptor recorded with @ffmpeg/core 0.12.10.
const pixel = `# ffprobe output

[pixel_formats.pixel_format.0]
name=yuv420p
nb_components=3
log2_chroma_w=1
log2_chroma_h=1
bits_per_pixel=12

[pixel_formats.pixel_format.0.flags]
big_endian=0
palette=0
bitstream=0
hwaccel=0
planar=1
rgb=0
alpha=0

[pixel_formats.pixel_format.0.components.component.0]
index=1
bit_depth=8

[pixel_formats.pixel_format.0.components.component.1]
index=2
bit_depth=8

[pixel_formats.pixel_format.0.components.component.2]
index=3
bit_depth=8

`;

for (const writer of ["ini", "ini=h=0"]) {
  it(`matches recorded pixel section spacing and paths with ${writer}`, async () => {
    const expected = writer === "ini" ? pixel : pixel.replaceAll("pixel_formats.", "").replaceAll("components.", "");
    const args = ["-v", "error", "-show_pixel_formats", "-of", writer];
    const sync = evalSyncFfprobe(undefined, args);
    const result = await run(args);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toBe(sync);
    expect(result.stdout.slice(0, result.stdout.indexOf(writer === "ini" ? "[pixel_formats.pixel_format.1]" : "[pixel_format.1]"))).toBe(expected);
    const limited = await run(args, undefined, new TextEncoder().encode(result.stdout).length - 1);
    expect(limited.exitCode).toBe(1);
    expect(limited.stdout).toBe("");
    expect(limited.stderr).toContain("maxOutputBytes");
  });
}

const wav = encodeWav({ sampleRate: 16000, channels: [new Float64Array(8)] }, { tags: { artist: "Band" } });
const avi = readFileSync(new URL("./fixtures/mp4-ast/stream-names.avi", import.meta.url));
const metadata = new TextEncoder().encode(";FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=1000\ntitle=One\n");

it("separates sibling sections after an empty parent without counting omitted fields", () => {
  expect([...iniSection({ omitted: undefined, disposition: {}, tags: { title: "One" } }, "stream")].join(""))
    .toBe("\n[stream]\n[stream.disposition]\n\n[stream.tags]\ntitle=One\n");
});

for (const scalars of [true, false]) {
  const gap = scalars ? "\n" : "";
  for (const { name, input, entries, expected } of [
    { name: "format tags", input: wav,
      entries: `${scalars ? "format=format_name:" : ""}format_tags=artist`,
      expected: `# ffprobe output\n\n[format]\n${scalars ? "format_name=wav\n" : ""}${gap}[format.tags]\nartist=Band\n` },
    { name: "stream disposition", input: wav,
      entries: `${scalars ? "stream=codec_name:" : ""}stream_disposition=default`,
      expected: `# ffprobe output\n\n${scalars ? "\n\n" : ""}[streams.stream.0]\n${scalars ? "codec_name=pcm_s16le\n" : ""}${gap}[streams.stream.0.disposition]\ndefault=0\n` },
    { name: "stream tags", input: avi,
      entries: `${scalars ? "stream=codec_name:" : ""}stream_tags=title`,
      expected: "# ffprobe output\n" + (scalars ? "\n\n" : "") + ["Alice", "Bob"].map((title, i) =>
        `\n[streams.stream.${i}]\n${scalars ? "codec_name=aac\n" : ""}${gap}[streams.stream.${i}.tags]\ntitle=${title}\n`).join("") },
    { name: "chapter tags", input: metadata,
      entries: `${scalars ? "chapter=id:" : ""}chapter_tags=title`,
      expected: `# ffprobe output\n\n[chapters.chapter.0]\n${scalars ? "id=0\n" : ""}${gap}[chapters.chapter.0.tags]\ntitle=One\n` }
  ]) {
    it(`separates ${name} according to parent fields (scalars=${scalars})`, async () => {
      const args = ["-v", "error", "-show_entries", entries, "-of", "ini", "-"];
      expect(evalSyncFfprobe(input, args)).toBe(expected);
      const result = await run(args, input);
      expect(result.exitCode, result.stderr).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout).toBe(expected);
    });
  }
}
