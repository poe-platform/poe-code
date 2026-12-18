import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { FuseFileSystem } from "safe-bash-contracts";
import { run } from "./test-helpers.js";

const maximum = 9007199254740991n;
const row = "  41 41 41 41 41 41 41 41  41 41 41 41 41 41 41 41  |AAAAAAAAAAAAAAAA|\n";
const diagnostic = "hexdump: offset exceeds safe integer range\n";

async function sparseFile(start: bigint) {
  const memory = createMemoryFuseFileSystem();
  const payload = new Uint8Array(32).fill(65);
  await writeFuseFile(memory, "/virtual", payload);
  const ranges: [bigint, bigint | undefined][] = [];
  const reads: [bigint, number][] = [];
  let releases = 0, forgets = 0, destroys = 0;
  const fs: FuseFileSystem = {
    ...memory,
    async getattr(...args) { return { ...await memory.getattr(...args), size: start + 32n }; },
    async openReadRange(ino, offset, end, controls) {
      ranges.push([offset, end]);
      return memory.open(ino, { access: "read", ...controls });
    },
    async read(_ino, _fh, offset, count) {
      reads.push([offset, count]);
      assert.equal(offset, start, "must seek directly to the tiny payload");
      assert.equal(count, 32);
      return payload;
    },
    async release(...args) { releases++; await memory.release(...args); },
    async forget(...args) { forgets++; await memory.forget(...args); },
    async destroy() { destroys++; await memory.destroy(); },
  };
  return { fs, async verify() {
    assert.deepEqual(ranges, [[start, start + 32n]]);
    assert.deepEqual(reads, [[start, 32]]);
    assert.equal(releases, 1);
    assert.equal(forgets, 1);
    assert.equal(destroys, 0, "the command owns a borrowed scope, not the provider");
    await fs.destroy();
    assert.equal(destroys, 1);
  } };
}

for (const distance of [0n, 16n, 32n]) {
  test(`canonical offsets stay safe ${distance} bytes below the boundary`, async () => {
    const start = maximum - distance;
    const { fs, verify } = await sparseFile(start);
    const result = await run(["-vC", "-s", String(start), "-n32", "/virtual"], undefined, {
      limits: { maxInputBytes: 32, maxWork: 2000, maxOutputBytes: 512, maxBufferedBytes: 4096 },
    }, { fs });
    assert.equal(result.exitCode, distance === 32n ? 0 : 1);
    assert.equal(Buffer.from(result.stderr, "hex").toString(), distance === 32n ? "" : diagnostic);
    const expected = distance === 0n ? "" : start.toString(16) + row
      + (distance === 32n ? (start + 16n).toString(16) + row + maximum.toString(16) + "\n" : "");
    assert.equal(Buffer.from(result.stdout, "hex").toString(), expected);
    await verify();
  });
}

test("squeezed rows cannot advance beyond the safe offset boundary", async () => {
  const start = maximum - 16n;
  const { fs, verify } = await sparseFile(start);
  const result = await run(["-C", "-s", String(start), "-n32", "/virtual"], undefined, { limits: { maxInputBytes: 32 } }, { fs });
  assert.equal(result.exitCode, 1);
  assert.equal(Buffer.from(result.stdout, "hex").toString(), start.toString(16) + row);
  assert.equal(Buffer.from(result.stderr, "hex").toString(), diagnostic);
  await verify();
});

for (const distance of [0n, 32n]) {
  test(`custom current and final offsets stay safe ${distance} bytes below the boundary`, async () => {
    const start = maximum - distance;
    const { fs, verify } = await sparseFile(start);
    const result = await run(["-v", "-s", String(start), "-n32", "-e",
      '"%_ad %_ao %_ax:" 16/1 "%c" "\\n"', "-e", '"%_Ad %_Ao %_Ax\\n"', "/virtual"], undefined, {
      limits: { maxInputBytes: 32, maxWork: 3000, maxOutputBytes: 512, maxBufferedBytes: 8192 },
    }, { fs });
    assert.equal(result.exitCode, distance === 32n ? 0 : 1);
    assert.equal(Buffer.from(result.stderr, "hex").toString(), distance === 32n ? "" : diagnostic);
    const addresses = (value: bigint) => `${value} ${value.toString(8)} ${value.toString(16)}`;
    assert.equal(Buffer.from(result.stdout, "hex").toString(), distance === 0n ? ""
      : addresses(start) + ":" + "A".repeat(16) + "\n" + addresses(start + 16n) + ":" + "A".repeat(16) + "\n" + addresses(maximum) + "\n");
    await verify();
  });
}

for (const conversion of ["a", "A"]) {
  test(`custom _${conversion} offsets include padding without rounding`, async () => {
    const start = maximum - 32n;
    const { fs, verify } = await sparseFile(start);
    const result = await run(["-v", "-s", String(start), "-n32", "-e",
      `5/8 "%016x %_${conversion}x\\n"`, "/virtual"], undefined, { limits: { maxInputBytes: 32 } }, { fs });
    assert.equal(result.exitCode, 1);
    assert.equal(Buffer.from(result.stderr, "hex").toString(), diagnostic);
    assert.equal(result.stdout, "");
    await verify();
  });
}
