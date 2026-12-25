import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import reference from "../../mp4-ast/src/fixtures/loas-timestamps.json" with { type: "json" };

// Native-produced LOAS/LATM AAC-LC; probe complete physical packets on every input route.
for (const [fixture, sampleRate, clock, ticks, count] of [
  ["loas.latm", 48000, 28224000, 602112, 31],
  ["loas-timestamps", 44100, 28224000, 655360, 3]
] as const) for (const route of ["file", "stream", "stdin", "sync"]) {
  for (const section of ["streams", "packets", "frames"]) {
    it(`uses the demuxer clock for ${fixture} ${section} via ${route}`, async () => {
      const bytes = fixture === "loas-timestamps" ? Buffer.from(reference.input, "base64")
        : readFileSync(new URL(`./fixtures/mp4-ast/${fixture}`, import.meta.url));
      const args = ["-v", "error", "-show_format", "-show_streams",
        ...(section === "streams" ? ["-f", "loas"] : ["-count_packets"]),
        ...(section === "frames" ? ["-count_frames"] : []),
        "-show_data_hash", "sha256", ...(section === "streams" ? [] : [`-show_${section}`]),
        "-of", "json", route === "stdin" ? "-" : "/input"];
      let output = "", diagnostic = "";
      if (route === "sync") output = evalSyncFfprobe(undefined, args, () => bytes)!;
      else {
        const base = createMemoryFuseFileSystem();
        await writeFuseFile(base, "/input", bytes);
        const fs = route === "stream" ? new Proxy(base, { get(target, key) {
    if (key === "openSnapshot" || key === "openReadRange") return undefined;
                    if (key === "fileInfo") return async (...args: Parameters<NonNullable<typeof target.fileInfo>>) => ({ ...await target.fileInfo!(...args), seekable: false });
          const value = Reflect.get(target, key, target);
          return typeof value === "function" ? value.bind(target) : value;
        } }) : base;
        const result = await createFfprobeCommand().execute({
          command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
          signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {
            for (let offset = 0; offset < bytes.length; offset += 13) yield bytes.subarray(offset, offset + 13);
          } },
          stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
        });
        expect(result.exitCode, diagnostic).toBe(0);
      }
      const probe = JSON.parse(output);
      expect(probe.format.format_name).toBe("loas");
      expect(probe.streams[0]).toMatchObject({
        codec_name: "aac_latm", profile: "LC", channels: 1,
        disposition: { default: 0 },
        sample_rate: String(sampleRate), time_base: `1/${clock}`,
        duration_ts: count * ticks, duration: (count * 1024 / sampleRate).toFixed(6)
      });
      expect(probe.streams[0]).not.toHaveProperty("id");
      expect(probe.streams[0]).not.toHaveProperty("tags");
      expect(probe.streams[0]).not.toHaveProperty("nb_frames");
      if (section === "streams") {
        expect(probe.streams[0]).not.toHaveProperty("nb_read_packets");
        return;
      }
      expect(probe.streams[0].nb_read_packets).toBe(String(count));
      if (section === "frames") expect(probe.streams[0].nb_read_frames).toBe(String(count));
      expect(probe[section]).toHaveLength(count);
      if (section === "packets" && fixture === "loas.latm") {
        expect(createHash("sha256").update(probe.packets.map((packet: { data_hash: string }) => packet.data_hash).join("\n")).digest("hex"))
          .toBe("0772444570349fea01f59ecaa9b4ad15603a606790823d077497d621ed43e76c");
      }
      for (const [index, record] of probe[section].entries()) {
        const time = (index * 1024 / sampleRate).toFixed(6);
        const duration = (1024 / sampleRate).toFixed(6);
        if (section === "packets" && fixture === "loas-timestamps") {
          for (const field of ["pts", "pts_time", "dts", "dts_time", "duration", "duration_time"]) {
            expect(record).not.toHaveProperty(field);
          }
          const { data_hash, ...packet } = record;
          expect(data_hash).toBe(`SHA256:${createHash("sha256").update(bytes.subarray(
            Number(packet.pos), Number(packet.pos) + Number(packet.size))).digest("hex")}`);
          expect(packet).toEqual(reference.packets[index]);
        } else {
          expect(record).toMatchObject({ pts: index * ticks, pts_time: time });
          if (section === "packets") {
            expect(record).toMatchObject({ dts: index * ticks, dts_time: time, duration: ticks, duration_time: duration });
            continue;
          }
          expect(record).toMatchObject({
            pkt_dts: index * ticks, pkt_dts_time: time,
            best_effort_timestamp: index * ticks, best_effort_timestamp_time: time,
            duration: ticks, duration_time: duration, nb_samples: 1024
          });
          expect(record).toMatchObject({
            pkt_duration: ticks, pkt_duration_time: duration
          });
        }
      }
    });
  }
}
