import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

for (const explicit of [true, false]) for (const route of ["retained", "stream", "stdin"]) for (const writer of ["json", "json=c=1", "default", "csv", "flat", "compact"]) {
  it(`preserves ${explicit ? "explicit" : "automatic"} MP3 ${writer} output via injected ${route} input`, async () => {
    const bytes = new Uint8Array(8340); for (let pos = 0; pos < bytes.length; pos += 417) bytes.set([255, 251, 144, 0], pos);
    const base = createMemoryFuseFileSystem(); await writeFuseFile(base, "/input.mp3", bytes);
    const args = [...(explicit ? ["-f", "mp3"] : []), "-of", writer, "-show_format", "-show_streams", "-show_packets", "-show_frames", "-count_packets", "-count_frames", route === "stdin" ? "-" : "/input.mp3"];
    const expected = evalSyncFfprobe(bytes, args, () => bytes);
    let closed = false, output = "", admitted = 0;
    async function* chunks() { const borrowed = new Uint8Array(13); try {
      for (let pos = 0; pos < bytes.length; pos += borrowed.length) { const size = Math.min(borrowed.length, bytes.length - pos); borrowed.set(bytes.subarray(pos, pos + size)); yield borrowed.subarray(0, size); }
    } finally { closed = true; } }
    const core = base;
  const inputs = new Set<Awaited<ReturnType<typeof core.open>>>(), active = new Set<Awaited<ReturnType<typeof core.open>>>();

  const fs = new Proxy(core, { get(target, key) {
    if (key === "openSnapshot" || key === "openReadRange") return undefined;
    if (key === "open") return async (...args: Parameters<typeof core.open>) => { const handle = await target.open(...args); inputs.add(handle); return handle; };
    if (key === "fileInfo") return async (...args: Parameters<NonNullable<typeof core.fileInfo>>) => {
      const info = await target.fileInfo!(...args); return inputs.has(args[1]) && route === "stream" ? { ...info, seekable: false } : info;
    };
    if (key === "read") return async (...args: Parameters<typeof core.read>) => {
      if (inputs.has(args[1])) { active.add(args[1]); if (route === "stream") args[3] = Math.min(args[3], 13); else expect(args[3]).toBeLessThanOrEqual(417); }
      return target.read(...args);
    };

    if (key === "release") return async (...args: Parameters<typeof core.release>) => {
      inputs.delete(args[1]); if (active.delete(args[1])) { closed = true; }  await target.release(...args);
    };
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  } });

    const result = await createFfprobeCommand().execute({ command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs, signal: new AbortController().signal,
      inputBudget: { maxBytes: bytes.length, check(total) { admitted = total; } }, stdin: route === "stdin" ? chunks() : { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { expect(closed).toBe(true); output += new TextDecoder().decode(chunk); } }, stderr: { async write(chunk) { throw new Error(new TextDecoder().decode(chunk)); } }
    });
    expect(result.exitCode).toBe(0); expect(output).toBe(expected); expect(admitted).toBe(bytes.length);
  });
}
it.each(["file", "stdin", "count-only", "sync"])("reports actual MP3 packet/frame counts for %s", async route => {
  const bytes = new Uint8Array(10 + 384 * 52);
  bytes.set([73, 68, 51, 4, 0, 0, 0, 0, 0, 0]);
  for (let i = 0; i < 52; i++) bytes.set([255, 251, 148, 0], 10 + i * 384);
  bytes.set(new TextEncoder().encode("Info"), 46);
  const args = ["-v", "error", ...(route === "count-only" ? [] : ["-show_packets"]), "-count_packets", "-count_frames",
    "-show_entries", `${route === "count-only" ? "" : "packet=pts,duration,size:"}stream=nb_frames,nb_read_packets,nb_read_frames`, "-of", "json", route === "stdin" ? "-" : "/tone.mp3"];
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/tone.mp3", bytes);
  let output = "";
  if (route === "sync") output = evalSyncFfprobe(bytes, args, () => bytes)!;
  else {
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() { yield bytes; } },
      stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { throw new Error(new TextDecoder().decode(chunk)); } }
    });
    expect(result.exitCode).toBe(0);
  }
  expect(JSON.parse(output)).toEqual({
    programs: [], stream_groups: [],
    ...(route === "count-only" ? {} : { packets: Array.from({ length: 51 }, (_, i) => ({ pts: i * 338688, duration: 338688, size: "384" })) }),
    streams: [{ nb_read_packets: "51", nb_read_frames: "51" }]
  });
});
