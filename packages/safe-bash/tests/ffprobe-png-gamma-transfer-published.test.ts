import assert from "node:assert/strict";
import { test } from "node:test";
import { crc32 } from "node:zlib";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// FFmpeg n7.0.2 pngdec.c populate_avctx_color_fields uses strict gamma windows
// and explicit color metadata precedence. pixdesc.c supplies the output names.
const base = Buffer.from("89504e470d0a1a0a0000000d4948445200000002000000020802000000fdd49a730000000467414d410000b18f0bfc61050000001149444154789c63f8cfc0c0f01f8c8018001df003fdd3d07d260000000049454e44ae426082", "hex");

function chunk(type: string, data: Uint8Array): Buffer {
  const bytes = Buffer.alloc(data.length + 12);
  bytes.writeUInt32BE(data.length);
  bytes.write(type, 4);
  bytes.set(data, 8);
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
  return bytes;
}

function gammaChunk(value: number): Buffer {
  const data = Buffer.alloc(4);
  data.writeUInt32BE(value);
  return chunk("gAMA", data);
}

async function checkColor(chunks: readonly Uint8Array[], color: Record<string, string>) {
  const bytes = Buffer.concat([base.subarray(0, 33), ...chunks, base.subarray(49)]);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in.png", bytes);
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand({ limits: {
      maxInputBytes: bytes.length, maxOutputBytes: 8192
    } }).execute({
      command: "ffprobe", args: ["-v", "error", "-show_entries",
        "stream=width,color_primaries,color_transfer:frame=width,color_primaries,color_transfer:frame_side_data=side_data_type", "-of", "json", "/in.png"],
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(part) { stdout += new TextDecoder().decode(part); } },
      stderr: { async write(part) { stderr += new TextDecoder().decode(part); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const output = JSON.parse(stdout);
    assert.equal(output.streams.length, 1);
    assert.equal(output.frames.length, 1);
    for (const row of [output.streams[0], output.frames[0]]) {
      const selected = Object.fromEntries(Object.entries(row).filter(([key]) =>
        ["width", "color_primaries", "color_transfer"].includes(key)));
      assert.deepEqual(selected, { width: 2, ...color });
    }
    return output;
  } finally {
    await fs.destroy();
  }
}

for (const [center, transfer] of [[45455, "bt470m"], [35714, "bt470bg"], [38462, "smpte428"], [100000, "linear"]] as const) {
  test(`bundled ffprobe reports PNG gamma ${center} with strict boundaries on streams and frames`, async () => {
    for (const delta of [-100, -99, 0, 99, 100]) {
      await checkColor([gammaChunk(center + delta)], Math.abs(delta) < 100 ? { color_transfer: transfer } : {});
    }
  });
}

test("bundled ffprobe retains cHRM primaries alongside gamma and omits unknown gamma", async () => {
  const chrm = Buffer.from("00007a26000080840000fa00000080e8000075300000ea6000003a9800001770", "hex");
  await checkColor([chunk("cHRM", chrm), gammaChunk(45455)], { color_primaries: "bt709", color_transfer: "bt470m" });
  await checkColor([gammaChunk(50000)], {});
  await checkColor([], {});
});

test("bundled ffprobe honors PNG color profile precedence in either chunk order", async () => {
  const srgb = chunk("sRGB", Uint8Array.of(0));
  const cicp = chunk("cICP", Uint8Array.of(9, 16, 0, 1));
  // Zlib-compressed Adobe RGB ICC profile. FFprobe's initial AVDISCARD_ALL
  // probe skips iCCP; decoding attaches it while retaining the context colors.
  const iccp = chunk("iCCP", Buffer.concat([Buffer.from("profile\0\0"), Buffer.from("eJxjYGAyYQACJgEGhty8kqIgdyeFiMgoBQYkkJhcXOAYEODDgBN8u8bACKIv6+JWgxNwpaQWJwPpP0Bck1xQVMLAwFgBZGuUlxSA2AuAbJGkbDB7C4hdFBLkDGSfALL50iHsGyB2EoT9AsQuAnoCyP4BUp8OZjPxgM2BsEH+E4HaCwJKjkUlmWmpFQrB+Wkl5YlFqQqOlhYKns7OCgFF+WmZOanIAUKSYhygJLWiBEQ75xdUFmWmZ5QoYBhqZGBowYCIi8+B4DBmFDuDHj8gkFxaVAZlMjIZE+YjzJgjwcDgv5SBgeUPQsykl4FhgQ4DA/9UhJiaIQODgD4Dw745AB6sWio=", "base64")]));
  for (const [profiles, color, sideData] of [
    [[srgb], { color_primaries: "bt709", color_transfer: "iec61966-2-1" }, undefined],
    [[iccp], { color_transfer: "bt470m" }, [{ side_data_type: "ICC profile" }]],
    [[iccp, srgb], { color_primaries: "bt709", color_transfer: "iec61966-2-1" }, [{ side_data_type: "ICC profile" }]],
    [[cicp, iccp, srgb], { color_primaries: "bt2020", color_transfer: "smpte2084" }, undefined],
    [[chunk("cICP", Uint8Array.of(2, 2, 0, 1))], {}, undefined]
  ] as const) {
    for (const chunks of [[gammaChunk(45455), ...profiles], [...profiles.toReversed(), gammaChunk(45455)]]) {
      const output = await checkColor(chunks, color);
      assert.deepEqual(output.frames[0].side_data_list, sideData);
    }
  }
});
