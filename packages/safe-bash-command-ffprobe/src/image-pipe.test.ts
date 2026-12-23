import { readFileSync } from "node:fs";
import { crc32, deflateSync } from "node:zlib";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, type FfprobeCommandsOptions } from "./index.js";
import { evalSyncFfprobe } from "./media.js";

// Independently constructed PNG; the command's encoder is not the test oracle.
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC", "base64");
const entries = "stream=codec_name,codec_type,width,height,pix_fmt,nb_read_frames,nb_read_packets:packet=pts,pos,size:frame=pts,pkt_pos,pkt_size";

async function run(bytes: Uint8Array, pipe: boolean, options: FfprobeCommandsOptions = {}, fields = entries) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", bytes);
    const args = ["-v", "error", "-f", "image2pipe", "-count_frames", "-count_packets",
      "-show_entries", fields, "-of", "json", pipe ? "pipe:0" : "/in"];
    let output = "", diagnostic = "";
    const result = await createFfprobeCommand(options).execute({
      command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {
        for (let offset = 0; offset < bytes.length; offset += 11) yield bytes.subarray(offset, offset + 11);
      } },
      stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
    });
    return { ...result, output, diagnostic, args };
  } finally { await fs.destroy(); }
}

for (const pipe of [false, true]) {
  for (const count of [1, 3]) {
    it(`counts ${count} PNG datastreams through ${pipe ? "stdin" : "a literal file"}`, async () => {
      const bytes = Buffer.concat(Array.from({ length: count }, () => png));
      const result = await run(bytes, pipe);
      expect(result.exitCode, result.diagnostic).toBe(0);
      const expected = {
        packets_and_frames: Array.from({ length: count }, (_, pts) => [
          { type: "packet", pts, size: String(png.length) },
          { type: "frame", pts, pkt_pos: String(pts * png.length), pkt_size: String(png.length) }
        ]).flat(), programs: [], stream_groups: [],
        streams: [{ codec_name: "png", codec_type: "video", width: 1, height: 1, pix_fmt: "rgb24",
          nb_read_frames: String(count), nb_read_packets: String(count) }]
      };
      expect(JSON.parse(result.output)).toEqual(expected);
      expect(JSON.parse(evalSyncFfprobe(bytes, result.args, () => bytes)!)).toEqual(expected);
    });
  }
  for (const limits of [{ maxFrames: 2 }, { maxSamplesPerTrack: 2 }, { maxPixelsPerFrame: 0 }, { maxInputBytes: png.length * 2 }, { maxMemoryBytes: 1 }]) {
    it(`enforces ${Object.keys(limits)[0]} on ${pipe ? "stdin" : "file"} image packets`, async () => {
      const result = await run(Buffer.concat([png, png, png]), pipe, { limits });
      expect(result.exitCode).not.toBe(0);
      expect(result.diagnostic).toContain("maxInputBytes" in limits && !pipe ? "EFBIG" : Object.keys(limits)[0]);
      expect(result.output).toBe("");
    });
  }
}

// Recorded native FFmpeg/FFprobe 7.0.2 image2pipe packets; TIFF intentionally stays one frame.
const fixtures = JSON.parse(readFileSync(new URL("./fixtures/image-pipe.json", import.meta.url), "utf8"));
for (const fixture of fixtures) {
  for (const pipe of [false, true]) {
    it(`counts native ${fixture.name} packets through ${pipe ? "stdin" : "file"}`, async () => {
      const result = await run(Buffer.from(fixture.hex, "hex"), pipe, {},
        "stream=codec_name,width,height,nb_read_frames,nb_read_packets:packet=size:frame=width,height");
      expect(result.exitCode, result.diagnostic).toBe(0);
      expect(JSON.parse(result.output)).toEqual(fixture.expected);
    });
  }
}

it.each(["truncated", "trailing junk"])("rejects a %s PNG sequence without publishing partial output", async mode => {
  const bytes = Buffer.concat([png, png, png]);
  const result = await run(mode === "truncated" ? bytes.subarray(0, -1) : Buffer.concat([bytes, Buffer.from("junk")]), true);
  expect(result.exitCode).not.toBe(0);
  expect(result.diagnostic).toContain("image2pipe");
  expect(result.output).toBe("");
});

it("counts three independently constructed gray PNGs without requesting packet or frame rows", async () => {
  const chunk = (type: string, data: Buffer) => {
    const bytes = Buffer.alloc(data.length + 12);
    bytes.writeUInt32BE(data.length);
    bytes.write(type, 4);
    data.copy(bytes, 8);
    bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
    return bytes;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(16); header.writeUInt32BE(16, 4); header[8] = 8;
  const bytes = Buffer.concat(Array.from({ length: 3 }, (_, frame) => {
    const pixels = Buffer.alloc(16 * 17);
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) pixels[y * 17 + x + 1] = (frame * 31 + x * 11 + y * 7) % 256;
    return Buffer.concat([png.subarray(0, 8), chunk("IHDR", header),
      // An embedded signature is payload, not another frame boundary.
      chunk("tEXt", Buffer.concat([Buffer.from("note\0"), png])),
      chunk("IDAT", deflateSync(pixels)), chunk("IEND", Buffer.alloc(0))]);
  }));
  const result = await run(bytes, true, {}, "stream=codec_name,codec_type,width,height,pix_fmt,nb_read_frames");
  expect(result.exitCode, result.diagnostic).toBe(0);
  expect(JSON.parse(result.output)).toEqual({ programs: [], stream_groups: [], streams: [
    { codec_name: "png", codec_type: "video", width: 16, height: 16, pix_fmt: "gray", nb_read_frames: "3" }
  ] });
});
