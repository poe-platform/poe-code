import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg n7.0.2 outputs: two 4x2 frames per input at 5 fps.
const cases = [
  {
    "format": "gray",
    "filter": "[0:v][1:v]blend=all_mode=difference[out]",
    "inputs": [
      "1316191c1f2225281a1d202326292c2f",
      "97999b9d9fa1a3a59c9ea0a2a4a6a8aa"
    ],
    "expected": "84838281807f7e7d8281807f7e7d7c7b"
  },
  {
    "format": "gray",
    "filter": "[0:v][1:v]blend=all_mode=average[out]",
    "inputs": [
      "1316191c1f2225281a1d202326292c2f",
      "97999b9d9fa1a3a59c9ea0a2a4a6a8aa"
    ],
    "expected": "55575a5c5f6164665b5d606265676a6c"
  },
  {
    "format": "gray16le",
    "filter": "[0:v][1:v]blend=all_mode=difference[out]",
    "inputs": [
      "e9030604230440045d047a049704b4045a0477049404b104ce04eb0408052505",
      "a30fce0ff90f24104f107a10a510d0102c1057108210ad10d81003112e115911"
    ],
    "expected": "ba0bc80bd60be40bf20b000c0e0c1c0cd20be00bee0bfc0b0a0c180c260c340c"
  },
  {
    "format": "gray16le",
    "filter": "[0:v][1:v]blend=all_mode=normal:all_opacity=0[out]",
    "inputs": [
      "e9030604230440045d047a049704b4045a0477049404b104ce04eb0408052505",
      "a30fce0ff90f24104f107a10a510d0102c1057108210ad10d81003112e115911"
    ],
    "expected": "a30fce0ff90f24104f107a10a510d0102c1057108210ad10d81003112e115911"
  },
  {
    "format": "gray16le",
    "filter": "[0:v][1:v]blend=all_mode=normal:all_opacity=1[out]",
    "inputs": [
      "e9030604230440045d047a049704b4045a0477049404b104ce04eb0408052505",
      "a30fce0ff90f24104f107a10a510d0102c1057108210ad10d81003112e115911"
    ],
    "expected": "e9030604230440045d047a049704b4045a0477049404b104ce04eb0408052505"
  },
  {
    "format": "yuv420p10le",
    "filter": "[0:v][1:v]blend=all_mode=difference[out]",
    "inputs": [
      "6500760087009800a900ba00cb00dc009e00af00d700e80084009500a600b700c800d900ea00fb00bd00ce00f6000701",
      "f701040211021e022b023802450252021c02290241024e020a021702240231023e024b02580265022f023c0254026102"
    ],
    "expected": "92018e018a01860182017e017a0176017e017a016a016601860182017e017a01760172016e016a0172016e015e015a01"
  },
  {
    "format": "yuv420p10le",
    "filter": "[0:v][1:v]blend=c1_mode=difference[out]",
    "inputs": [
      "6500760087009800a900ba00cb00dc009e00af00d700e80084009500a600b700c800d900ea00fb00bd00ce00f6000701",
      "f701040211021e022b023802450252021c02290241024e020a021702240231023e024b02580265022f023c0254026102"
    ],
    "expected": "6500760087009800a900ba00cb00dc007e017a01d700e80084009500a600b700c800d900ea00fb0072016e01f6000701"
  },
  {
    "format": "yuv420p10le",
    "filter": "[0:v][1:v]blend=all_mode=normal:all_opacity=0[out]",
    "inputs": [
      "6500760087009800a900ba00cb00dc009e00af00d700e80084009500a600b700c800d900ea00fb00bd00ce00f6000701",
      "f701040211021e022b023802450252021c02290241024e020a021702240231023e024b02580265022f023c0254026102"
    ],
    "expected": "f701040211021e022b023802450252021c02290241024e020a021702240231023e024b02580265022f023c0254026102"
  }
];

async function run(format: string, inputs: Buffer[], filter: string, output = "rawvideo", extra: string[] = [], maxMemoryBytes?: number) {
  const volume = Volume.fromJSON({ "/a": inputs[0]!, "/b": inputs[1]!, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits: { maxMemoryBytes } }), {
    command: "ffmpeg", args: ["-v", "error", "-y", ...["/a", "/b"].flatMap(path => [
      "-f", "rawvideo", "-pix_fmt", format, "-s", "4x2", "-r", "5", "-i", path
    ]), "-filter_complex", filter, "-map", "[out]", "-fps_mode", "passthrough",
    "-pix_fmt", format, ...extra, "-f", output, "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.deepEqual(volume.readFileSync("/a"), inputs[0]);
  assert.deepEqual(volume.readFileSync("/b"), inputs[1]);
  return { result, stderr, bytes: volume.readFileSync("/out") as Buffer };
}

for (const fixture of cases) {
  it(`blends separate ${fixture.format} inputs with ${fixture.filter}`, async () => {
    const inputs = fixture.inputs.map(hex => Buffer.from(hex, "hex"));
    const expected = Buffer.from(fixture.expected, "hex");
    const raw = await run(fixture.format, inputs, fixture.filter);
    assert.equal(raw.result.exitCode, 0, raw.stderr);
    assert.deepEqual(raw.bytes, expected);
    const hash = await run(fixture.format, inputs, fixture.filter, "framehash");
    assert.equal(hash.result.exitCode, 0, hash.stderr);
    const lines = hash.bytes.toString().trim().split("\n");
    assert.ok(lines.includes("#tb 0: 1/5"));
    const frames = [expected.subarray(0, expected.length / 2), expected.subarray(expected.length / 2)];
    assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line => line.split(",").map(value => value.trim())),
      frames.map((frame, index) => ["0", String(index), String(index), "1", String(frame.length),
        createHash("sha256").update(frame).digest("hex")]));
  });
}

it("uses graph pad order for normal blend and preserves downstream filtering", async () => {
  const fixture = cases.find(value => value.format === "gray16le")!;
  const inputs = fixture.inputs.map(hex => Buffer.from(hex, "hex"));
  const output = await run(fixture.format, inputs, "[1:v:0][0:v:0]blend,select='eq(n,1)'[out]");
  assert.equal(output.result.exitCode, 0, output.stderr);
  assert.deepEqual(output.bytes, inputs[1]!.subarray(inputs[1]!.length / 2));
});

for (const [filter, message] of [
  ["[0:v]blend[out]", "two video inputs"],
  ["[0:v][2:v]blend[out]", "unavailable"],
  ["[0:v][1:v]blend[wrong]", "mapped exactly once"],
  ["[0:v][1:v]blend=all_mode=multiply[out]", "mode"],
  ["[0:v][1:v]blend=all_opacity=0.5[out]", "opacity"],
  ["[0:v][1:v]blend=all_expr=A[out]", "option"]
]) it(`rejects unsupported blend graph ${filter} without replacing output`, async () => {
  const fixture = cases[0]!;
  const output = await run(fixture.format, fixture.inputs.map(hex => Buffer.from(hex, "hex")), filter!);
  assert.notEqual(output.result.exitCode, 0);
  assert.ok(output.stderr.includes(message!), output.stderr);
  assert.equal(output.bytes.toString(), "KEEP");
});

it("rejects unsynchronized inputs instead of silently pairing unrelated frames", async () => {
  const fixture = cases[0]!;
  const inputs = fixture.inputs.map(hex => Buffer.from(hex, "hex"));
  inputs[1] = inputs[1]!.subarray(0, 8);
  const output = await run(fixture.format, inputs, fixture.filter);
  assert.notEqual(output.result.exitCode, 0);
  assert.ok(output.stderr.includes("matching frame counts"), output.stderr);
  assert.equal(output.bytes.toString(), "KEEP");
});

it("accounts for native blend output before allocating it", async () => {
  const fixture = cases[0]!;
  const output = await run(fixture.format, fixture.inputs.map(hex => Buffer.from(hex, "hex")), fixture.filter,
    "rawvideo", [], 160);
  assert.notEqual(output.result.exitCode, 0);
  assert.ok(output.stderr.includes("maxMemoryBytes"), output.stderr);
  assert.equal(output.bytes.toString(), "KEEP");
});
