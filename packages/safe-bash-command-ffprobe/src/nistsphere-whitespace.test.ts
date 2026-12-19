import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";
import cases from "./fixtures/nistsphere-tags.json" with { type: "json" };

// Compact recorded FFprobe WASM 5.1.4 results: 100 mono PCM16 samples at 8 kHz.
for (const { name, fields, expected } of cases) {
  for (const order of ["01", "10"]) {
    for (const format of [[], ["-f", "nistsphere"]]) {
      it(`projects NIST ${name} tags with byte order ${order}, format ${format.join(" ") || "auto"}`, async () => {
        const bytes = Buffer.alloc(1224);
        bytes.fill(32, 0, 1024);
        bytes.write(`NIST_1A\n   1024\nchannel_count -i 1\nsample_rate -i 8000\nsample_count -i 100\nsample_n_bytes -i 2\nsample_byte_format -s2 ${order}\nsample_coding -s3 pcm\n${fields}end_head\n`);
        const fs = createMemoryFuseFileSystem();
        await writeFuseFile(fs, "/in.sph", bytes);
        let output = "", diagnostic = "";
        const args = ["-v", "error", ...format, "-show_entries", "format_tags", "-of", "json", "/in.sph"];
        const result = await createFfprobeCommand().execute({
          command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
          signal: new AbortController().signal, stdin: (async function* () {})(),
          stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
        });
        expect(result.exitCode, diagnostic).toBe(0);
        expect(JSON.parse(output)).toEqual(expected);
      });
    }
  }
}

it.each([{ maxMemoryBytes: 2047 }, { maxOutputBytes: 1 }])(
  "enforces NIST probe limits: %j", async limits => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/in.sph", readFileSync(new URL("./fixtures/mp4-ast/nist-little.sph", import.meta.url)));
    let output = "", diagnostic = "";
    const result = await createFfprobeCommand({ limits }).execute({
      command: "ffprobe",
      ...createCommandArguments(["-v", "error", "-show_entries", "format_tags", "-of", "json", "/in.sph"]),
      cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode).toBe(1);
    expect(output).toBe("");
    expect(diagnostic).toContain(Object.keys(limits)[0]);
  }
);
