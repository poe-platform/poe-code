import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import cases from "./nistsphere-key-cases.json" with { type: "json" };

// Recorded FFprobe WASM 5.1.4 results for 100 silent mono PCM16 samples at 8 kHz.
for (const { name, fields, expected } of cases) for (const order of ["01", "10"]) {
  for (const explicit of [false, true]) {
    it(`matches NIST SPHERE key scanning for ${name}, byte order ${order}, explicit=${explicit}`, async () => {
      const header = `NIST_1A\n   1024\nchannel_count -i 1\nsample_rate -i 8000\nsample_count -i 100\nsample_n_bytes -i 2\nsample_byte_format -s2 ${order}\nsample_coding -s3 pcm\n${fields}end_head\n`;
      const bytes = Buffer.concat([Buffer.from(header.padEnd(1024, " ")), Buffer.alloc(200)]);
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/in.sph", bytes);
      const args = ["-v", "error", ...(explicit ? ["-f", "nistsphere"] : []),
        "-show_entries", "format_tags", "-of", "json", "/in.sph"];
      let output = "", diagnostic = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode, diagnostic).toBe(0);
      expect(diagnostic).toBe("");
      expect(JSON.parse(output)).toEqual(expected);
      if (!explicit && order === "01") {
        expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(expected);
      }
    });
  }
}
