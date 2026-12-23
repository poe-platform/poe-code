import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { soxCommands } from "../src/commands/sox/index.js";
import { encodeWav } from "../src/audio-ast.js";

// Recorded SoX 14.4.2 outputs for the authored unsigned PCM8 bytes.
const input = Buffer.from("123a576980a6cbf0", "hex");
const cases = [
  { flags: "", hex: "123a576980a6cbf0" },
  { flags: "-X", hex: "485cea960165d30f" },
  { flags: "-N", hex: "21a37596086abc0f" },
  { flags: "-X -N", hex: "84c5ae6910563df0" }
];
const raw = "-t raw -r 8000 -c 1 -e unsigned-integer -b 8 -L";

for (const format of ["raw", "wav"]) {
  test(`bundled SoX reverses PCM8 ${format} input and preserves wider samples`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
    t.after(async () => { await shell.dispose(); await fs.destroy(); });
    for (const bits of [8, 16, 24, 32] as const) {
      const samples = Float64Array.from(input, byte => (byte - 128) / 128);
      const payload = Buffer.alloc(input.length * bits / 8);
      for (let i = 0; i < input.length; i++) {
        if (bits === 8) payload[i] = input[i]!;
        else payload.writeIntLE(samples[i]! * 2 ** (bits - 1), i * bits / 8, bits / 8);
      }
      const source = format === "raw" ? payload
        : encodeWav({ sampleRate: 8000, channels: [samples] }, { bitsPerSample: bits });
      await writeFuseFile(fs, "/in", source);
      const options = `-t raw -r 8000 -c 1 -e ${bits === 8 ? "unsigned" : "signed"}-integer -b ${bits} -L`;
      for (const { flags, hex } of cases) {
        const result = await shell.exec(`sox -D ${format === "raw" ? options : "-t wav"} ${flags} /in ${options} /out`);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), bits === 8 ? Buffer.from(hex, "hex") : payload,
          `${bits}-bit ${format} ${flags}`);
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), Buffer.from(source));
    }
  });
}

test("bundled SoX scopes reversal to each input before concatenating or merging", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, "/in", input);
  const channels = cases.slice(1).map(({ hex }) => Buffer.from(hex, "hex"));
  for (const mode of ["--combine concatenate", "--combine merge"]) {
    const result = await shell.exec(`sox -D ${mode} ${raw} -X /in ${raw} -N /in ${raw} -X -N /in -t raw -e unsigned-integer -b 8 -L /out`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const expected = mode.endsWith("concatenate") ? Buffer.concat(channels)
      : Buffer.from(Array.from(input, (_, frame) => channels.map(channel => channel[frame]!)).flat());
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
  }
});

test("bundled SoX preserves reversed binary samples through shell redirections", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, "/in", input);
  for (const { flags, hex } of cases.slice(1)) {
    const result = await shell.exec(`sox -D ${raw} ${flags} - ${raw} - < /in > /out`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.from(hex, "hex"));
  }
});
