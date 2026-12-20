import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { nistSphereAst } from "@poe-code/mp4-ast";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, type MediaCommandsOptions } from "./media.js";

function sphere(samples: number, headerSize = 1024, order = "01") {
  const bytes = new Uint8Array(headerSize + samples * 2);
  bytes.set(new TextEncoder().encode(`NIST_1A\n${String(headerSize).padStart(7)}\nchannel_count -i 1\nsample_count -i ${samples}\nsample_rate -i 8000\nsample_n_bytes -i 2\nsample_byte_format -s2 ${order}\nsample_coding -s3 pcm\nspeaker_id -s3 Ada\nend_head\n`));
  bytes.fill(37, headerSize);
  return bytes;
}

async function run(bytes: Uint8Array, args: string[], options: MediaCommandsOptions = {}, failure?: "cancel" | "short", inputLimit?: number) {
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController();
  await writeFuseFile(fs, "/input", bytes);
  const spans: { offset: number; length: number }[] = [];
  const read = fs.read.bind(fs);
  vi.spyOn(fs, "read").mockImplementation(async (...params) => {
    if (failure === "cancel") controller.abort(new Error("cancelled NIST read"));
    const chunk = failure === "short" ? new Uint8Array() : await read(...params);
    spans.push({ offset: Number(params[2]), length: chunk.length });
    return chunk;
  });
  const release = vi.spyOn(fs, "release");
  let output = "", diagnostic = "";
  try {
    const result = await Promise.resolve(createFfprobeCommand(options).execute({
      command: "ffprobe", ...createCommandArguments(["-v", "error", ...args, "-of", "json", "/input"]),
      cwd: "/", env: {}, fs, signal: controller.signal,
      ...(inputLimit === undefined ? {} : { inputBudget: { maxBytes: inputLimit, check(size: number) {
        if (size > inputLimit) throw new Error("input limit exceeded");
      } } }),
      stdin: (async function* () {})(),
      stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
    })).catch(error => ({ error }));
    return { result, output, diagnostic, spans, releases: release.mock.calls.length };
  } finally { await fs.destroy(); }
}

for (const explicit of [false, true]) for (const samples of [4096, 8192, 16384]) {
  for (const [entries, expected] of [
    ["sample_rate,channels", { sample_rate: "8000", channels: 1 }],
    ["codec_name,duration_ts", { codec_name: "pcm_s16le", duration_ts: samples }]
  ] as const) it(`reads only the NIST header for ${entries}, explicit=${explicit}, samples=${samples}`, async () => {
    const result = await run(sphere(samples), [...explicit ? ["-f", "nistsphere"] : [], "-show_entries", `stream=${entries}`]);
    expect(result.result, result.diagnostic).toEqual({ exitCode: 0 });
    expect(JSON.parse(result.output).streams).toEqual([expected]);
    expect(result.spans.every(span => span.offset + span.length <= 1024), JSON.stringify(result.spans)).toBe(true);
    expect(result.spans.reduce((sum, span) => sum + span.length, 0)).toBeLessThanOrEqual(1052);
  });
}

for (const explicit of [false, true]) for (const headerSize of [1024, 2048]) it(`preserves complete metadata with a ${headerSize}-byte header and big-endian samples, explicit=${explicit}`, async () => {
  const bytes = sphere(4096, headerSize, "10");
  // Padding after end_head is not another field.
  bytes.set(new TextEncoder().encode("not a valid field"), headerSize - 32);
  const args = [...explicit ? ["-f", "nistsphere"] : [], "-show_streams", "-show_format"];
  const result = await run(bytes, args);
  expect(result.result, result.diagnostic).toEqual({ exitCode: 0 });
  const resident = await run(bytes, args, { asts: [nistSphereAst()] });
  expect(JSON.parse(result.output)).toEqual(JSON.parse(resident.output));
  expect(result.spans.every(span => span.offset + span.length <= headerSize)).toBe(true);
});

for (const args of [["-show_packets", "-show_data"], ["-show_frames"], ["-count_packets", "-count_frames", "-show_streams"]]) {
  it(`preserves payload requests: ${args.join(" ")}`, async () => {
    const bytes = sphere(1024);
    const selection = ["-f", "nistsphere", ...args];
    const result = await run(bytes, selection);
    const resident = await run(bytes, selection, { asts: [nistSphereAst()] });
    expect(result.result).toEqual(resident.result);
    expect(result.output).toBe(resident.output);
    expect(result.diagnostic).toBe(resident.diagnostic);
    expect(result.spans.some(span => span.offset + span.length > 1024)).toBe(true);
  });
}

for (const declared of [1000, 9999999]) it(`rejects invalid declared header length ${declared}`, async () => {
  const bytes = sphere(4096);
  bytes.set(new TextEncoder().encode(String(declared).padStart(7) + "\n"), 8);
  const result = await run(bytes, ["-f", "nistsphere", "-show_streams"]);
  expect(result.result).toEqual({ exitCode: 1 });
  expect(result.diagnostic).toContain("Invalid NIST SPHERE header length");
  expect(result.spans.every(span => span.offset + span.length <= 16)).toBe(true);
});

it("rejects a missing end_head without reading PCM", async () => {
  const bytes = sphere(4096);
  const end = new TextDecoder().decode(bytes.subarray(0, 1024)).indexOf("end_head");
  bytes.fill(32, end, end + 8);
  const result = await run(bytes, ["-f", "nistsphere", "-show_streams"]);
  expect(result.result).toEqual({ exitCode: 1 });
  expect(result.diagnostic).toContain("NIST SPHERE");
  expect(result.spans.every(span => span.offset + span.length <= 1024)).toBe(true);
});

for (const contextLimit of [false, true]) it(`admits the entire input size before reads, context=${contextLimit}`, async () => {
  const result = await run(sphere(4096), ["-f", "nistsphere", "-show_streams"],
    contextLimit ? {} : { limits: { maxInputBytes: 1024 } }, undefined, contextLimit ? 1024 : undefined);
  expect(result.result).toEqual({ exitCode: 1 });
  expect(result.diagnostic).toContain(contextLimit ? "input limit" : "maxInputBytes");
  expect(result.spans).toEqual([]);
  expect(result.releases).toBe(1);
});

for (const failure of ["cancel", "short"] as const) it(`releases the NIST source after ${failure}`, async () => {
  const result = await run(sphere(4096), ["-f", "nistsphere", "-show_streams"], {}, failure);
  if (failure === "cancel") expect(result.result).toEqual({ error: new Error("cancelled NIST read") });
  else {
    expect(result.result).toEqual({ exitCode: 1 });
    expect(result.diagnostic).toContain("Truncated");
  }
  expect(result.releases).toBe(1);
});

for (const limits of [{ maxSamplesPerTrack: 1 }, { maxDurationSeconds: 0.1 }]) it(`preserves PCM media limits: ${JSON.stringify(limits)}`, async () => {
  const result = await run(sphere(4096), ["-f", "nistsphere", "-show_streams"], { limits });
  expect(result.result).toEqual({ exitCode: 1 });
  expect(result.diagnostic).toContain(Object.keys(limits)[0]);
  expect(result.spans.every(span => span.offset + span.length <= 1024)).toBe(true);
});

for (const explicit of [false, true]) for (const resident of [false, true]) {
  for (const [coding, order, channels] of [["PCM", "01", 1], ["PcM", "10", 2]] as const) {
    it(`probes NIST ${coding}, channels=${channels}, explicit=${explicit}, resident=${resident}`, async () => {
      const bytes = Buffer.alloc(1024 + 17 * channels * 2);
      bytes.write(`NIST_1A\n   1024\nchannel_count -i ${channels}\nsample_count -i 17\nsample_rate -i 16000\nsample_n_bytes -i 2\nsample_byte_format -s2 ${order}\nsample_coding -s3 ${coding}\nend_head\n`);
      const result = await run(bytes, [
        ...explicit ? ["-f", "nistsphere"] : [], "-show_entries",
        "stream=codec_name,sample_rate,channels,duration_ts,bits_per_sample"
      ], resident ? { asts: [nistSphereAst()] } : {});
      expect(result.result, result.diagnostic).toEqual({ exitCode: 0 });
      expect(JSON.parse(result.output)).toEqual({ programs: [], stream_groups: [], streams: [{
        codec_name: order === "01" ? "pcm_s16le" : "pcm_s16be",
        sample_rate: "16000", channels, bits_per_sample: 16, duration_ts: 17
      }] });
      if (!resident) expect(result.spans.every(span => span.offset + span.length <= 1024)).toBe(true);
    });
  }
}
