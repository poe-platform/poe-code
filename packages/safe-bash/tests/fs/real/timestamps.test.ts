import { setattrFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import native from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { bytes, fixture } from "./helpers.js";

test("setattr forwards exact historical nanoseconds", async (context) => {
  const { filesystem, root } = await fixture(context);
  await writeFuseFile(filesystem, "file", bytes("data"));
  const original = filesystem.setattr!;
  const calls: Parameters<typeof original>[] = [];
  filesystem.setattr = context.mock.fn(async (...args) => {
    calls.push(args);
    return original(...args);
  });
  for (const [atimeMs, mtimeMs] of [[10000, 20000], [1_600_000_000_125, 1_650_000_000_250]] as const) {
    const previousCalls = calls.length;
    await setattrFusePath(filesystem, "file", { atimeNs: BigInt(atimeMs) * 1_000_000n, mtimeNs: BigInt(mtimeMs) * 1_000_000n });
    assert.equal(calls.length, previousCalls + 1);
    const [, changes] = calls[previousCalls]!;
    assert.equal(changes.atimeNs, BigInt(atimeMs) * 1_000_000n);
    assert.equal(changes.mtimeNs, BigInt(mtimeMs) * 1_000_000n);
    const stat = await native.stat(join(root, "file"), { bigint: true });
    assert.equal(stat.mtimeNs, BigInt(mtimeMs) * 1_000_000n);
    context.diagnostic(`HISTORICAL ATIME OBSERVATION: requested=${changes.atimeNs} observed=${stat.atimeNs}; forwarding is asserted, host atime persistence is not`);
  }
  assert.equal(calls.length, 2);
});
