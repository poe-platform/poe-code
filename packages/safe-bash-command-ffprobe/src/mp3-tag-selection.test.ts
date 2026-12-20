import { expect, it } from "vitest";
import { encodeId3 } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";
import fixture from "./fixtures/tag-selection.json" with { type: "json" };

// Recorded FFprobe 5.1.4 input and field expectations; no native tool runs in tests.
for (const length of [256, 1024, 4096, 32768]) {
  for (const selected of ["stream=sample_rate", "format_tags=artist", "format_tags=title"]) {
    it(`reads only selected ID3 values for ${selected} with a ${length}-byte title`, async () => {
      const title = "x".repeat(length), id3 = encodeId3({ title, artist: "Artist" }, [], [], 4);
      const bytes = Buffer.concat([id3, Buffer.from(fixture.audioHex, "hex")]);
      const base = createMemoryFuseFileSystem();
      await writeFuseFile(base, "/input.mp3", bytes);
      let overlap = 0n, output = "", error = "";
      const inputs = new Set<Awaited<ReturnType<typeof base.open>>>();
      const fs = new Proxy(base, { get(target, key) {
        if (key === "open") return async (...args: Parameters<typeof base.open>) => {
          const handle = await target.open(...args); inputs.add(handle); return handle;
        };
        if (key === "read") return async (...args: Parameters<typeof base.read>) => {
          const result = await target.read(...args);
          // The fixed ID3/frame headers and encoding byte precede the title.
          if (inputs.has(args[1])) {
            const start = args[2] > 21n ? args[2] : 21n;
            const readEnd = args[2] + BigInt(result.length), titleEnd = BigInt(21 + length);
            const end = readEnd < titleEnd ? readEnd : titleEnd;
            if (end > start) overlap += end - start;
          }
          return result;
        };
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      } });
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", ...createCommandArguments(["-v", "error", "-show_entries", selected, "-of", "json", "/input.mp3"]),
        cwd: "/", env: {}, fs, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { error += new TextDecoder().decode(chunk); } }
      });
      expect(error).toBe("");
      expect(result.exitCode).toBe(0);
      const actual = JSON.parse(output);
      if (selected === "stream=sample_rate") expect(actual.streams).toEqual([{ sample_rate: "48000" }]);
      else expect(actual).toEqual({ format: { tags: selected === "format_tags=title" ? { title } : { artist: "Artist" } } });
      expect(overlap).toBe(selected === "format_tags=title" ? BigInt(length * 2) : 0n);
    });
  }
}
