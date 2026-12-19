import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";

async function run(input: Buffer, format: string, filter: string, size = "4x2") {
  const volume = Volume.fromJSON({ "/in": input });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format, "-video_size", size,
      "-framerate", "4", "-i", "/in", "-vf", filter, "-fps_mode", "passthrough",
      "-pix_fmt", format, "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  assert.deepEqual(volume.readFileSync("/in"), input);
  return volume.readFileSync("/out");
}

// Complete raw outputs from the FFmpeg n7.0.2 vf_blend.c/blend_modes.c reference.
for (const [format, source, options, expected] of [
  ["gray", "075099e22b74bd0662abf43d86cf1861",
    "c0_mode=difference:c1_mode=average:c2_mode=addition:c3_mode=normal:all_opacity=1", "5b5b5ba55b5ba55b"],
  ["gray", "075099e22b74bd0662abf43d86cf1861",
    "c0_mode=difference:c1_mode=average:c2_mode=addition:c3_mode=normal:all_opacity=0.5", "5e83a77170955e5e"],
  ["gray16le", "07003e247548ac6ce3901ab551d988fd2c2d63519a75d19908be3fe27606ad2a",
    "all_mode=difference:all_opacity=1", "252d252d252d252d252d252ddbd2dbd2"]
] as const) {
  it(`blends exact ${format} samples with ${options}`, async () => {
    assert.deepEqual(await run(Buffer.from(source, "hex"), format, `tblend=${options}`), Buffer.from(expected, "hex"));
  });
}

for (const format of ["gray", "gray16le"]) {
  const first = format === "gray" ? [0, 1, 127, 128, 254, 255] : [0, 1, 32767, 32768, 65534, 65535];
  const second = [...first].reverse();
  const encode = (samples: readonly number[]) => {
    if (format === "gray") return Buffer.from(samples);
    const bytes = Buffer.alloc(samples.length * 2);
    samples.forEach((sample, index) => bytes.writeUInt16LE(sample, index * 2));
    return bytes;
  };
  const input = encode([...first, ...second, ...first]);
  const unused = "c1_mode=addition:c2_mode=difference:c3_mode=average:c1_opacity=0:c2_opacity=0.5:c3_opacity=0:c1_expr=0:c2_expr=1:c3_expr=2";
  for (const [options, expected] of [
    ["all_mode=normal", [...second, ...first]],
    [`c0_mode=normal:${unused}`, [...second, ...first]],
    [`c0_mode=normal:c0_opacity=0:${unused}`, [...first, ...second]],
    [`c0_mode=average:${unused}`, Array<number>(12).fill(format === "gray" ? 127 : 32767)],
    [`c0_mode=addition:${unused}`, Array<number>(12).fill(format === "gray" ? 255 : 65535)],
    [`c0_expr=B:${unused}`, [...first, ...second]],
    [`c0_expr='X+Y*W+W+H+SW+SH+N+T*4':${unused}`, [9, 10, 11, 12, 13, 14, 11, 12, 13, 14, 15, 16]]
  ] as const) {
    it(`uses only component zero for odd-width ${format} frames: ${options}`, async () => {
      assert.deepEqual(await run(input, format, `tblend=${options}`, "3x2"), encode(expected));
    });
  }
  it(`preserves ${format} null input and disabled blend history`, async () => {
    assert.deepEqual(await run(input, format, "null", "3x2"), input);
    assert.deepEqual(await run(input, format, "tblend=c0_expr=B:enable='eq(n,2)',select='eq(t,0.5)'", "3x2"), encode(second));
  });
}
