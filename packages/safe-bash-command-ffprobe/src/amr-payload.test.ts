import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import cases from "./fixtures/amr-payload.json" with { type: "json" };

// FFprobe 5.1.4 recordings of the first three complete NB/WB frames.
for (const { band, packets } of cases) {
  const header = band === "nb" ? 6 : 9;
  const size = band === "nb" ? 32 : 61;
  const bytes = readFileSync(new URL(`./fixtures/mp4-ast/amr-copy-${band}.amr`, import.meta.url))
    .subarray(0, header + 3 * size);

  for (const route of ["file", "stdin", "explicit", "sync"]) for (const mode of ["hash", "data", "both"]) {
    it(`exposes AMR-${band} packet ${mode} via ${route}`, async () => {
      const args = ["-v", "error", "-of", "json", ...(route === "explicit" ? ["-f", "amr"] : []),
        ...(mode !== "data" ? ["-show_data_hash", "sha256"] : []), ...(mode !== "hash" ? ["-show_data"] : []),
        "-show_entries", "packet=pos,data,data_hash", route === "stdin" ? "pipe:0" : "/in.amr"];
      let output = "", error = "";
      if (route === "sync") output = evalSyncFfprobe(undefined, args, () => bytes) ?? "";
      else {
        const fs = createMemoryFuseFileSystem();
        try {
          await writeFuseFile(fs, "/in.amr", bytes);
          const result = await createFfprobeCommand({ limits: { maxInputBytes: bytes.length } }).execute({
            command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
            signal: new AbortController().signal,
            stdin: { async *[Symbol.asyncIterator]() {
              for (let offset = 0; offset < bytes.length; offset += 13) yield bytes.subarray(offset, offset + 13);
            } },
            stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
            stderr: { async write(chunk) { error += new TextDecoder().decode(chunk); } }
          });
          expect(result.exitCode, error).toBe(0);
          expect(error).toBe("");
        } finally { await fs.destroy(); }
      }
      expect(output).not.toBe("");
      expect(JSON.parse(output)).toEqual({ packets: packets.map(({ pos, data, data_hash }) => ({
        pos, ...(mode !== "hash" ? { data } : {}), ...(mode !== "data" ? { data_hash } : {})
      })) });
      for (const [index, packet] of packets.entries()) {
        const offset = header + index * size;
        expect(packet.pos).toBe(String(offset));
        expect(packet.data_hash).toBe("SHA256:" + createHash("sha256").update(bytes.subarray(offset, offset + size)).digest("hex"));
      }
    });
  }

  for (const [limit, value] of [["maxInputBytes", bytes.length - 1], ["maxMemoryBytes", 1], ["maxOutputBytes", 1]] as const) {
    it(`enforces ${limit} for AMR-${band} packet payloads`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/in.amr", bytes);
        let output = "", error = "";
        const result = await createFfprobeCommand({ limits: { [limit]: value } }).execute({
          command: "ffprobe", ...createCommandArguments(["-show_data", "-show_data_hash", "sha256",
            "-show_entries", "packet=pos,data,data_hash", "-of", "json", "/in.amr"]),
          cwd: "/", env: {}, fs, signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {} },
          stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { error += new TextDecoder().decode(chunk); } }
        });
        expect(result.exitCode).toBe(1);
        expect(output).toBe("");
        expect(error).toContain(limit);
      } finally { await fs.destroy(); }
    });
  }
}
