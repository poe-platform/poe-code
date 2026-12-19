import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createCommandArguments } from "safe-bash-contracts";
import { createFfmpegCommand } from "./index.js";

// Complete raw outputs from native FFmpeg 7.0.2, including bypass controls.
for (const [format, input, filter, expected] of [
  ["gray16le", "ff03ff03ff03ff0301000100010001000903090309030903", "tmix=frames=2",
    "ff03ff03ff03ff0300020002000200028501850185018501"],
  ["rgb48le", "ff0300010003ff0300010003ff0300010003ff030001000301008900400301008900400301008900400301008900400309034d019a0209034d019a0209034d019a0209034d019a02", "tmix=frames=2:weights=1 3",
    "ff0300010003ff0300010003ff0300010003ff03000100030001a70030030001a70030030001a70030030001a700300347021c01c40247021c01c40247021c01c40247021c01c402"],
  ["yuv444p10le", "ff03ff03ff03ff030001000100010001000300030003000301000100010001008900890089008900400340034003400309030903090309034d014d014d014d019a029a029a029a02", "tmix=frames=2:planes=0",
    "ff03ff03ff03ff0300010001000100010003000300030003ff03ff03ff03ff0300010001000100010003000300030003010001000100010089008900890089004003400340034003"],
  ["gray16be", "ffff80010001c351fffd0001ffff03fffffb01017fff0309", "tmix=frames=2",
    "ffff80010001c351fffe4001800063a8fffc0081bfff0384"],
  ["gray16le", "ffff0180010051c3fdff0100ffffff03fbff0101ff7f0903", "tmix=frames=2",
    "ffff0180010051c3feff01400080a863fcff8100ffbf8403"],
  ["rgb48be", "ffffffffffff800180018001000100010001c351c351c351fffdfffdfffd000100010001ffffffffffff03ff03ff03fffffbfffbfffb0101010101017fff7fff7fff030903090309", "tmix=frames=2:weights=1 3",
    "ffffffffffff800180018001000100010001c351c351c351fffefffefffe200120012001c000c000c00033d433d433d4fffcfffcfffc00c100c100c19fff9fff9fff034603460346"],
  ["rgba64le", "ffffffffffffffff0180018001800180010001000100010051c351c351c351c3fdfffdfffdfffdff0100010001000100ffffffffffffffffff03ff03ff03ff03fbfffbfffbfffbff0101010101010101ff7fff7fff7fff7f0903090309030903", "tmix=frames=2:weights=1 3",
    "ffffffffffffffff0180018001800180010001000100010051c351c351c351c3fefffefffefffeff012001200120012000c000c000c000c0d433d433d433d433fcfffcfffcfffcffc100c100c100c100ff9fff9fff9fff9f4603460346034603"],
  ["rgba64be", "ffffffffffffffff80018001800180010001000100010001c351c351c351c351fffdfffdfffdfffd0001000100010001ffffffffffffffff03ff03ff03ff03fffffbfffbfffbfffb01010101010101017fff7fff7fff7fff0309030903090309", "tmix=frames=2:planes=0",
    "ffffffffffffffff80018001800180010001000100010001c351c351c351c351ffffffffffffffff80018001800180010001000100010001c351c351c351c351fffdfffdfffdfffd0001000100010001ffffffffffffffff03ff03ff03ff03ff"],
  ["yuv444p10le", "ff03010001005103ff03010001005103ff03010001005103fd030100ff03ff03fd030100ff03ff03fd030100ff03ff03fb030101ff030903fb030101ff030903fb030101ff030903", "tmix=frames=2",
    "ff03010001005103ff03010001005103ff03010001005103fe0301000002a803fe0301000002a803fe0301000002a803fc038100ff038403fc038100ff038403fc038100ff038403"],
  ["yuv444p10le", "ff03010001005103ff03010001005103ff03010001005103fd030100ff03ff03fd030100ff03ff03fd030100ff03ff03fb030101ff030903fb030101ff030903fb030101ff030903", "tmix=frames=2:scale=1",
    "ff0302000200ff03ff0302000200ff03ff0302000200ff03ff030200ff03ff03ff030200ff03ff03ff030200ff03ff03ff030201ff03ff03ff030201ff03ff03ff030201ff03ff03"],
  ["yuv420p10le", "ff03010001005103ff03ff03fd030100ff03ff03fd03fd03fb030101ff030903fb03fb03", "tmix=frames=2:planes=2",
    "ff03010001005103ff03ff03ff03010001005103fe03ff03fd030100ff03ff03fc03fd03"],
  ["yuv420p16le", "ffff0180010051c3fffffffffdff0100ffffff03fdfffdfffbff0101ff7f0903fbfffbff", "tmix=frames=2",
    "ffff0180010051c3fffffffffeff01400080a863fefffefffcff8100ffbf8403fcfffcff"],
  ["yuv444p16le", "ffff0180010051c3ffff0180010051c3ffff0180010051c3fdff0100ffffff03fdff0100ffffff03fdff0100ffffff03fbff0101ff7f0903fbff0101ff7f0903fbff0101ff7f0903", "tmix=frames=2:weights=-1 2",
    "ffff0180010051c3ffff0180010051c3ffff0180010051c3fbff0000ffff0000fbff0000ffff0000fbff0000ffff0000f9ff010200001302f9ff010200001302f9ff010200001302"]
] as const) {
  for (const [expression, output] of [[filter, expected], ["null", input], ["tmix=frames=1", input]]) {
    for (const graph of [false, true]) it(`tmix preserves ${format} samples: ${expression} (${graph ? "graph" : "simple"})`, async () => {
      const bytes = Buffer.from(input, "hex");
      const volume = Volume.fromJSON({ "/in.raw": bytes });
      const stdout: Uint8Array[] = [];
      const stderr: Uint8Array[] = [];
      const argumentValues = createCommandArguments([
        "-v", "error", "-f", "rawvideo", "-pixel_format", format, "-video_size", "2x2", "-framerate", "1", "-i", "/in.raw",
        ...(graph ? ["-filter_complex", `[0:v]${expression}[v]`, "-map", "[v]"] : ["-vf", expression!]),
        "-pix_fmt", format, "-f", "rawvideo", "pipe:1"
      ]);
      const result = await executeWithVolume(createFfmpegCommand(), {
        command: "ffmpeg", args: argumentValues.args, argumentValues,
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write(data: Uint8Array) { stdout.push(data); } },
        stderr: { async write(data: Uint8Array) { stderr.push(data); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
      assert.equal(Buffer.concat(stderr).toString(), "");
      assert.equal(Buffer.concat(stdout).toString("hex"), output);
      assert.deepEqual(volume.readFileSync("/in.raw"), bytes);
    });
  }
}
