import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";

// FFprobe WASM 5.1.4 recordings; append 200 bytes of silent mono PCM.
const cases = [
  { name: "empty title", header: "2e736e6400000030000000c80000000300001f40000000017469746c653d0a6172746973743d4b617900000000000000", tags: { title: "", artist: "Kay" } },
  { name: "empty genre", header: "2e736e6400000030000000c80000000300001f400000000167656e72653d0a6172746973743d4b617900000000000000", tags: { genre: "", artist: "Kay" } },
  { name: "mixed case and UTF-8", header: "2e736e6400000038000000c80000000300001f40000000015469744c453d4dc3a96c6f6469650a4172744953543d4b617900000000000000", tags: { title: "Mélodie", artist: "Kay" } },
  { name: "absent title and genre", header: "2e736e6400000028000000c80000000300001f4000000001616c62756d3d413d4200000000000000", tags: { album: "A=B" } },
  { name: "CRLF value", header: "2e736e6400000030000000c80000000300001f40000000017469746c653d4f6e650d0a6172746973743d54776f000000", tags: { title: "One\r", artist: "Two" } }
];

for (const { name, header, tags } of cases) for (const sampleRate of [8000, 44100]) {
  it(`preserves explicit AU annotations: ${name} at ${sampleRate} Hz`, async () => {
    const bytes = Buffer.from(header + "00".repeat(200), "hex");
    bytes.writeUInt32BE(sampleRate, 16);
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.au", bytes);
      let output = "", diagnostic = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe",
        ...createCommandArguments(["-v", "error", "-f", "au", "-show_entries", "format_tags", "-of", "json", "/in.au"]),
        cwd: "/", env: {}, fs, signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode, diagnostic).toBe(0);
      expect(diagnostic).toBe("");
      expect(JSON.parse(output)).toEqual({ format: { tags } });
    } finally { await fs.destroy(); }
  });
}
