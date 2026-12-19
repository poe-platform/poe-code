import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Native ffprobe codec names for AIFF/AIFC and AU PCM. Four silent frames
// exercise metadata only; no reference process or decoded samples are needed.
const cases = [
  ...[8, 16, 24, 32].map(bits => ({ format: "aiff", bits, encoding: "", float: false })),
  { format: "aiff", bits: 16, encoding: "NONE", float: false },
  { format: "aiff", bits: 16, encoding: "sowt", float: false },
  { format: "aiff", bits: 32, encoding: "fl32", float: true },
  { format: "aiff", bits: 64, encoding: "fl64", float: true },
  ...[8, 16, 24, 32, 32, 64].map((bits, index) => ({ format: "au", bits, encoding: String(index + 2), float: index >= 4 }))
];

for (const { format, bits, encoding, float } of cases) {
  const payload = 4 * bits / 8;
  const headerSize = format === "au" ? 24 : encoding ? 60 : 54;
  const bytes = Buffer.alloc(headerSize + payload);
  if (format === "au") {
    [0x2e736e64, headerSize, payload, Number(encoding), 8000, 1].forEach((value, index) => bytes.writeUInt32BE(value, index * 4));
  } else {
    bytes.write("FORM");
    bytes.writeUInt32BE(bytes.length - 8, 4);
    bytes.write(encoding ? "AIFC" : "AIFF", 8);
    bytes.write("COMM", 12);
    bytes.writeUInt32BE(encoding ? 24 : 18, 16);
    bytes.writeUInt16BE(1, 20);
    bytes.writeUInt32BE(4, 22);
    bytes.writeUInt16BE(bits, 26);
    Buffer.from("400bfa00000000000000", "hex").copy(bytes, 28); // Extended 8000 Hz.
    if (encoding) bytes.write(encoding, 38);
    bytes.write("SSND", headerSize - 16);
    bytes.writeUInt32BE(payload + 8, headerSize - 12);
  }
  const endian = encoding === "sowt" ? "little" : "big";
  const expected = {
    codec_name: bits === 8 ? "pcm_s8" : `pcm_${float ? "f" : "s"}${bits}${endian === "little" ? "le" : "be"}`,
    codec_long_name: bits === 8 ? "PCM signed 8-bit" : `PCM ${float ? `${bits}-bit floating point` : `signed ${bits}-bit`} ${endian}-endian`
  };

  it(`preserves ${format} ${encoding || "PCM"} ${bits}-bit codec metadata on automatic and explicit routes`, async () => {
    const fs = createMemoryFuseFileSystem();
    const filename = `/input.${format}`;
    await writeFuseFile(fs, filename, bytes);
    for (const explicit of [false, true]) for (const target of [filename, "-"]) {
      const args = ["-v", "error", "-show_entries", "stream=codec_name,codec_long_name", "-of", "json",
        ...explicit ? ["-f", format] : [], target];
      let output = "", diagnostic = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
        signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() { if (target === "-") yield bytes; } },
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode, diagnostic).toBe(0);
      expect(diagnostic).toBe("");
      expect(JSON.parse(output).streams).toEqual([expected]);
      expect(evalSyncFfprobe(target === "-" ? bytes : undefined, args, () => bytes)).toBe(output);
    }
  });
}
