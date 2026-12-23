import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts";
import { createSoxCommand } from "../src/commands/sox/index.js";

// Independently authored mono PCM16 fixtures, checked against SoX 14.4.2.
// Explicit little-endian AIFF is a SoX dialect, not standard AIFC sowt.
const pcm = Buffer.from("3412bbdc560498f8563499ba780666f7", "hex");
const little = Buffer.from(
  "464f524d3e00000041494646" +
  "434f4d4d120000000100080000001000400bfa00000000000000" +
  "53534e441800000000000000000000003412bbdc560498f8563499ba780666f7", "hex");
const big = Buffer.from(
  "464f524d0000003e41494646" +
  "434f4d4d000000120001000000080010400bfa00000000000000" +
  "53534e440000001800000000000000001234dcbb0456f8983456ba990678f766", "hex");
const rawOutput = ["-t", "raw", "-e", "signed-integer", "-b", "16", "-L", "out.raw"];

for (const { flags, le } of [
  { flags: [], le: false }, { flags: ["-B"], le: false },
  { flags: ["-L"], le: true }, { flags: ["-x"], le: true },
  { flags: ["--endian=swap"], le: true }
]) {
  test(`bundled SoX AIFF byte order: ${flags.join(" ") || "default"}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const command = createSoxCommand();
    let liveMemory = 0, peakMemory = 0, budgetChecks = 0;
    async function run(args: string[]) {
      const stderr: Uint8Array[] = [];
      const result = await command.execute({
        command: "sox", ...createCommandArguments(["-D", ...args]), cwd: "/", env: {}, fs,
        signal: AbortSignal.timeout(5000), stdin: (async function* () {})(),
        stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
        checkBudget() { budgetChecks++; },
        memoryBudget: { reserve(bytes) {
          liveMemory += bytes;
          peakMemory = Math.max(peakMemory, liveMemory);
          let released = false;
          return () => {
            assert.equal(released, false, "each reservation releases once");
            released = true;
            liveMemory -= bytes;
          };
        } }
      });
      assert.equal(liveMemory, 0, "all reservations are released");
      return { ...result, stderr: Buffer.concat(stderr).toString() };
    }
    try {
      await writeFuseFile(fs, "/in.aiff", le ? little : big);
      await writeFuseFile(fs, "/wrong.aiff", le ? big : little);
      const read = await run([...flags, "in.aiff", ...rawOutput]);
      assert.equal(read.exitCode, 0, read.stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")), pcm);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.aiff")), le ? little : big);
      const rejected = await run([...flags, "wrong.aiff", ...rawOutput]);
      assert.notEqual(rejected.exitCode, 0, "conflicting byte order must fail");

      // Produce WAV from the authored input, then exercise WAV → AIFF as reported.
      const wav = await run([...flags, "in.aiff", "in.wav"]);
      assert.equal(wav.exitCode, 0, wav.stderr);
      const written = await run(["in.wav", "-t", "aiff", "-e", "signed-integer", "-b", "16", ...flags, "out.aiff"]);
      assert.equal(written.exitCode, 0, written.stderr);
      const output = Buffer.from(await readFuseFile(fs, "/out.aiff"));
      assert.equal(output.toString("ascii", 0, 4), "FORM");
      assert.equal(output.toString("ascii", 8, 12), "AIFF");
      const view = new DataView(output.buffer, output.byteOffset, output.byteLength);
      assert.equal(view.getUint32(4, le), output.length - 8);
      let comm = false, sound = false;
      for (let offset = 12; offset < output.length;) {
        const id = output.toString("ascii", offset, offset + 4);
        const size = view.getUint32(offset + 4, le), start = offset + 8;
        assert.ok(start + size <= output.length, `${id} chunk fits`);
        if (id === "COMM") {
          comm = true;
          assert.equal(size, 18);
          assert.equal(view.getUint16(start, le), 1);
          assert.equal(view.getUint32(start + 2, le), 8);
          assert.equal(view.getUint16(start + 6, le), 16);
          assert.equal(output.subarray(start + 8, start + 18).toString("hex"), "400bfa00000000000000");
        } else if (id === "SSND") {
          sound = true;
          assert.equal(size, 24);
          assert.equal(view.getUint32(start, le), 0);
          assert.equal(view.getUint32(start + 4, le), 0);
          assert.deepEqual(output.subarray(start + 8, start + size), le ? pcm : big.subarray(54));
        }
        offset = start + size + size % 2;
      }
      assert.ok(comm && sound, "COMM and SSND chunks are present");
      const roundTrip = await run([...flags, "out.aiff", ...rawOutput]);
      assert.equal(roundTrip.exitCode, 0, roundTrip.stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")), pcm);
      assert.ok(peakMemory > 0, "execution reserves shared memory");
      assert.ok(budgetChecks > 0, "execution checks the shared work budget");
    } finally {
      await fs.destroy();
    }
  });
}
