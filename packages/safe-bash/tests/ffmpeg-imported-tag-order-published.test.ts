import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded with @ffmpeg/core 0.12.10; only the generated Lavf version differs
// in the bundled upstream FFmpeg. Keep tag order, spelling and escaping exact.
const fixtures: { name: string; base64: string; tags: string }[] = JSON.parse(
  readFileSync(new URL("./fixtures/ffmetadata-tag-order.json", import.meta.url), "utf8")
);

for (const { name, base64, tags } of fixtures) {
  for (const forced of name.endsWith(".wav") ? [false, true] : [false]) {
    for (const stdin of [false, true]) {
      it(`bundled FFmpeg puts imported ${name} tags before encoder, forced=${forced}, stdin=${stdin}`, async () => {
        const bytes = Buffer.from(base64, "base64");
        const fs = createMemoryFuseFileSystem();
        const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
        try {
          if (!stdin) await writeFuseFile(fs, `/${name}`, bytes);
          const result = await createFfmpegCommand().execute({
            command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
            args: ["-v", "error", ...(forced ? ["-f", "wav"] : []), "-i", stdin ? "-" : `/${name}`, "-f", "ffmetadata", "-"],
            stdin: (async function* () {
              if (stdin) for (let offset = 0; offset < bytes.length; offset += 13) yield bytes.subarray(offset, offset + 13);
            })(),
            stdout: { async write(chunk) { stdout.push(chunk.slice()); } },
            stderr: { async write(chunk) { stderr.push(chunk.slice()); } }
          });
          assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
          assert.equal(Buffer.concat(stderr).toString(), "");
          assert.equal(Buffer.concat(stdout).toString(), `;FFMETADATA1\n${tags}encoder=Lavf62.3.100\n`);
        } finally { await fs.destroy(); }
      });
    }
  }
}

for (const stdin of [false, true]) {
  for (const limit of ["maxInputBytes", "maxOutputBytes"] as const) {
    it(`bundled FFmetadata enforces ${limit}, stdin=${stdin}`, async () => {
      const bytes = Buffer.from(fixtures[0]!.base64, "base64");
      const fs = createMemoryFuseFileSystem();
      let outputBytes = 0, diagnostic = "";
      try {
        if (!stdin) await writeFuseFile(fs, "/a.wav", bytes);
        const result = await createFfmpegCommand({ limits: { [limit]: 1 } }).execute({
          command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          args: ["-v", "error", "-i", stdin ? "-" : "/a.wav", "-f", "ffmetadata", "-"],
          stdin: (async function* () {
            if (stdin) for (let offset = 0; offset < bytes.length; offset += 13) yield bytes.subarray(offset, offset + 13);
          })(),
          stdout: { async write(chunk) { outputBytes += chunk.length; } },
          stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
        });
        assert.notEqual(result.exitCode, 0);
        assert.ok(diagnostic.includes(limit === "maxInputBytes" ? "Media input limit exceeded" : "Media output limit exceeded"), diagnostic);
        assert.ok(outputBytes <= 1);
      } finally { await fs.destroy(); }
    });
  }
}
