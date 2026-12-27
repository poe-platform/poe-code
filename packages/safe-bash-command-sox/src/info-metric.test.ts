import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { expect, it, onTestFinished } from "vitest";
import { createSoxCommand } from "./index.js";

async function run(bytes: Uint8Array, flags: string[] = []) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/clip", bytes);
  let stdout = "", stderr = "";
  const result = await createSoxCommand().execute({
    args: ["--i", ...flags, "clip"], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { write: async (data: Uint8Array) => { stdout += new TextDecoder().decode(data); } },
    stderr: { write: async (data: Uint8Array) => { stderr += new TextDecoder().decode(data); } }
  } as unknown as CommandContext);
  expect(result.exitCode).toBe(0);
  expect(stderr).toBe("");
  return stdout;
}

// Native SoX 14.4.2: three significant digits for SI units, integer byte sizes.
it.each([
  { samples: 256, offset: 44, size: "300", rate: "75.0k" },
  { samples: 16, offset: 44, size: "60", rate: "240k" },
  { samples: 128, offset: 32, size: "160", rate: "80.0k" },
  { samples: 100, offset: 32, size: "132", rate: "84.5k" },
  { samples: 256, offset: 32, size: "288", rate: "72.0k" },
  { samples: 1000, offset: 32, size: "1.03k", rate: "66.0k" },
  { samples: 968, offset: 32, size: "1.00k", rate: "66.1k" },
  { samples: 1068, offset: 32, size: "1.10k", rate: "65.9k" }
])("preserves AU metric precision for $samples samples at offset $offset", async ({ samples, offset, size, rate }) => {
  for (const encoding of [1, 27]) {
    const bytes = Buffer.alloc(offset + samples);
    bytes.write(".snd");
    bytes.writeUInt32BE(offset, 4);
    bytes.writeUInt32BE(samples, 8);
    bytes.writeUInt32BE(encoding, 12);
    bytes.writeUInt32BE(8000, 16);
    bytes.writeUInt32BE(1, 20);
    bytes.fill(255, offset);
    expect(await run(bytes, ["-B"])).toBe(`${rate}\n`);
    expect(await run(bytes)).toContain(`File Size      : ${size}\nBit Rate       : ${rate}\n`);
  }
});

it("preserves significant zeros for IMA ADPCM bitrate", async () => {
  const bytes = Buffer.from("UklGRjQBAABXQVZFZm10IBQAAAARAAEAQB8AANcPAAAAAQQAAgD5AWZhY3QEAAAAZAAAAGRhdGEAAQAAAAA1AEYyM0MiIhIAqMrMzMvLy7u8u7y6q5uaCCFENURDQyRDMiQyIyMSEYi6zdu8vLy8y7t8hICAgICAgICAgICAgICAgICAgIAICIAIgAgICAgIgICAgICAiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiA==", "base64");
  expect(await run(bytes, ["-B"])).toBe("40.0k\n");
  expect(await run(bytes)).toContain("File Size      : 316\nBit Rate       : 40.0k\n");
});
