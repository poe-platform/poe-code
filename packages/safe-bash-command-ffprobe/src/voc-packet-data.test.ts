import { createHash } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Recorded FFprobe 5.1.4 packet positions and hex rows.
const header = "437265617469766520566f6963652046696c651a1a0014011f11";
const payload = "000102030405060708090a0b0c0d0e0f";
const continuation = "02080000202122232425262700";
const row = "0001 0203 0405 0607 0809 0a0b 0c0d 0e0f  ................\n";
const data = "\n00000000: " + row;
const tailData = "\n00000000: 2021 2223 2425 2627                       !\"#$%&'\n";
const cases = [
  { name: "voice", body: "011200008300" + payload + continuation, positions: [32, 52] },
  { name: "modern", body: "091c0000401f00001001040000000000" + payload + continuation, positions: [42, 62] },
  { name: "markers", body: "011200008300" + payload + "040200000100050800004578616d706c6500030300000f0083" + continuation, positions: [32, 77] },
  { name: "extended", body: "0804000080c10001011200008300" + payload + continuation, positions: [40, 60] },
  { name: "split", body: "091c0800401f00001001040000000000" + payload.repeat(129) + continuation, positions: [42, 2090, 2110] }
];
const args = ["-show_data", "-v", "error", "-show_entries", "packet=pos,data", "-of", "json"];

afterEach(() => vi.restoreAllMocks());

async function probe(bytes: Uint8Array, options: string[] = [], limits = {}, signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in.voc", bytes);
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand({ limits: {
      maxInputBytes: bytes.length, maxOutputBytes: 24576, maxMemoryBytes: 8388608, maxCpuMs: 1000, ...limits
    } }).execute({
      command: "ffprobe", ...createCommandArguments([...args, ...options, "/in.voc"]),
      cwd: "/", env: {}, fs, signal, stdin: (async function* () {})(),
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    return { ...result, stdout, stderr };
  } finally { await fs.destroy(); }
}

for (const fixture of cases) for (const explicit of [false, true]) {
  it(`dumps only VOC packet payloads for ${fixture.name}, forced=${explicit}`, async () => {
    const bytes = Buffer.from(header + fixture.body, "hex");
    const result = await probe(bytes, explicit ? ["-f", "voc"] : []);
    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
    const dumps = fixture.name === "split"
      ? ["\n" + Array.from({ length: 128 }, (_, i) => (i * 16).toString(16).padStart(8, "0") + ": " + row).join(""), data, tailData]
      : [data, tailData];
    expect(JSON.parse(result.stdout)).toEqual({
      packets: fixture.positions.map((pos, index) => ({ pos: String(pos), data: dumps[index] }))
    });
  });
}

it("supports synchronous VOC packet data and hashes", () => {
  const bytes = Buffer.from(header + cases[0]!.body, "hex");
  const output = evalSyncFfprobe(undefined, [...args, "-show_data_hash", "sha256",
    "-show_entries", "packet=pos,size,data,data_hash", "/in.voc"], () => bytes);
  expect(output).toBeDefined();
  expect(JSON.parse(output!)).toEqual({ packets: [
    { pos: "32", size: "16", data, data_hash: "SHA256:" + createHash("sha256").update(Buffer.from(payload, "hex")).digest("hex") },
    { pos: "52", size: "8", data: tailData, data_hash: "SHA256:" + createHash("sha256").update(Buffer.from("2021222324252627", "hex")).digest("hex") }
  ] });
});

for (const limits of [{ maxInputBytes: 32 }, { maxOutputBytes: 128 }, { maxMemoryBytes: 1 }, { maxSamplesPerTrack: 1 }]) {
  it(`bounds VOC packet dumping by ${Object.keys(limits)[0]}`, async () => {
    const result = await probe(Buffer.from(header + cases[4]!.body, "hex"), [], limits);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(Object.keys(limits)[0]);
    expect(result.stdout).toBe("");
  });
}

it("preserves cancellation while iterating VOC packet bytes", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel VOC packet data");
  const subarray = Uint8Array.prototype.subarray;
  let packetReads = 0;
  vi.spyOn(Uint8Array.prototype, "subarray").mockImplementation(function (this: Uint8Array, start, end) {
    // The selected continuation is a view into the original 61-byte input.
    if (this.length === 61 && start === 52 && end === 60) {
      packetReads++;
      // Parsing visits the payload once; rendering visits it again.
      if (packetReads === 2) controller.abort(reason);
    }
    return subarray.call(this, start, end);
  });
  await expect(probe(new Uint8Array(Buffer.from(header + cases[0]!.body, "hex")), [], {}, controller.signal)).rejects.toBe(reason);
  expect(packetReads).toBe(2);
});
