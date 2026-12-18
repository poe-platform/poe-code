import { expect, it, vi } from "vitest";
import { wavAst } from "@poe-code/mp4-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";

for (const mode of ["detector", "detector-and-cleanup", "cancel", "probe", "unused", "replay", "early-return"] as const) {
  it(`closes sniffed stdin exactly once on ${mode}`, async () => {
    const controller = new AbortController();
    const primary = new Error(mode === "cancel" ? "cancelled before replay" : "synthetic bad header");
    let reads = 0, closed = 0, output = "", diagnostic = "";
    const input = (async function* () {
      try {
        reads++; yield new Uint8Array(12).fill(42);
        reads++; yield Uint8Array.of(43);
      } finally { closed++; }
    })();
    const finish = input.return.bind(input);
    const returned = vi.spyOn(input, "return");
    if (mode === "detector-and-cleanup") returned.mockImplementation(async value => {
      await finish(value);
      throw new Error("cleanup failed");
    });
    const received: number[] = [];
    const { probeRecords: ignoredRecords, ...base } = wavAst();
    const plugin = {
      ...base,
      detect() {
        expect(reads).toBe(1);
        if (mode === "detector" || mode === "detector-and-cleanup") throw primary;
        if (mode === "cancel") controller.abort(primary);
        return true;
      },
      async probeMetadataStream(stream: AsyncIterable<Uint8Array>) {
        if (mode === "probe") throw primary;
        if (mode === "replay" || mode === "early-return") {
          for await (const chunk of stream) {
            received.push(...chunk);
            if (mode === "early-return") break;
          }
        }
        return { streams: [], chapters: [], format: { filename: "-", nb_streams: 0, nb_programs: 0, nb_stream_groups: 0,
          format_name: "wav", format_long_name: "WAV", start_time: "0", probe_score: 100 } };
      }
    };
    const pending = Promise.resolve(createFfprobeCommand({ asts: [plugin] }).execute({
      command: "ffprobe", ...createCommandArguments(["-show_streams", "-of", "json", "-"]),
      cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), signal: controller.signal, stdin: input,
      stdout: { async write(chunk) { expect(closed).toBe(1); output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
    }));
    if (mode === "cancel") await expect(pending).rejects.toBe(primary);
    else {
      const result = await pending;
      if (mode === "unused" || mode === "replay" || mode === "early-return") {
        expect(result.exitCode, diagnostic).toBe(0);
        expect(JSON.parse(output)).toEqual({ streams: [] });
      } else {
        expect(result.exitCode).toBe(1);
        expect(diagnostic).toBe("ffprobe: synthetic bad header\n");
        expect(output).toBe("");
      }
    }
    expect(reads).toBe(mode === "replay" ? 2 : 1);
    expect(closed).toBe(1);
    expect(returned).toHaveBeenCalledTimes(mode === "replay" ? 0 : 1);
    if (mode === "replay") expect(received).toEqual([...new Uint8Array(12).fill(42), 43]);
    if (mode === "early-return") expect(received).toEqual([...new Uint8Array(12).fill(42)]);
  });
}
