import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { expect, it, onTestFinished } from "vitest";
import { createSoxCommand, type SoxLimits } from "./index.js";
import cases from "./flac-annotations.json" with { type: "json" };

// Recorded SoX 14.4.2 conversions of authored 1024-frame, mono 8 kHz clips.
// Read physical length-prefixed records: normalized tags hide duplicate boundaries.
function records(bytes: Uint8Array): string[] {
  const data = Buffer.from(bytes);
  expect(data.subarray(0, 4).toString()).toBe("fLaC");
  let offset = 4;
  while (offset < data.length) {
    const header = data[offset]!, length = data.readUIntBE(offset + 1, 3);
    if ((header & 127) === 4) {
      let pos = offset + 8 + data.readUInt32LE(offset + 4);
      const count = data.readUInt32LE(pos), result: string[] = [];
      pos += 4;
      for (let index = 0; index < count; index++) {
        const size = data.readUInt32LE(pos);
        pos += 4;
        result.push(data.subarray(pos, pos + size).toString("utf8"));
        pos += size;
      }
      expect(pos).toBe(offset + 4 + length);
      return result;
    }
    if (header & 128) break;
    offset += 4 + length;
  }
  return [];
}

async function convert(hex: string, limits?: Partial<SoxLimits>) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = Buffer.from(hex, "hex"), sentinel = new TextEncoder().encode("sentinel");
  await writeFuseFile(fs, "/input", input);
  await writeFuseFile(fs, "/out.flac", sentinel);
  let stderr = "";
  const result = await createSoxCommand(limits ? { limits } : {}).execute({
    args: ["-D", "/input", "/out.flac"], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { write: async () => {} },
    stderr: { write: async (data: Uint8Array) => { stderr += new TextDecoder().decode(data); } }
  } as unknown as CommandContext);
  expect(await readFuseFile(fs, "/input")).toEqual(new Uint8Array(input));
  return { exitCode: result.exitCode, stderr, output: await readFuseFile(fs, "/out.flac"), sentinel };
}

it.each(cases)("preserves physical annotation records converting $name to FLAC", async fixture => {
  const result = await convert(fixture.hex);
  expect(result.stderr).toBe("");
  expect(result.exitCode).toBe(0);
  expect(records(result.output)).toEqual(fixture.records);
});

it.each([
  { maxInputBytes: 1 }, { maxOutputBytes: 1 }, { maxSamples: 1 }, { maxWorkSamples: 1 }
])("preserves the destination when conversion exceeds %j", async limits => {
  const result = await convert(cases[0]!.hex, limits);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("maxInputBytes" in limits ? "file too large" : "limit exceeded");
  expect(result.output).toEqual(result.sentinel);
});

it("includes annotation bytes in the exact output limit", async () => {
  const fixture = cases.find(fixture => fixture.name === "flac16-multi")!;
  const original = await convert(fixture.hex);
  const accepted = await convert(fixture.hex, { maxOutputBytes: original.output.length });
  expect(accepted.exitCode).toBe(0);
  expect(records(accepted.output)).toEqual(fixture.records);
  const rejected = await convert(fixture.hex, { maxOutputBytes: original.output.length - 1 });
  expect(rejected.exitCode).toBe(1);
  expect(rejected.output).toEqual(rejected.sentinel);
});
