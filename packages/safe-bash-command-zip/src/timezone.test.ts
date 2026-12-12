import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, readFuseFile, setattrFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { collectBytes, toByteSource } from "safe-bash-contracts";
import { settings } from "safe-bash-io-engine/commands/archive/internal";
import { decodeZipEntry, readZipArchive } from "safe-bash-zip-engine/zip-format";
import { createZipCommand } from "./index.js";

// Recorded Info-ZIP 3.0 calendar fields for epoch 1700000001.9: fractions
// are discarded, then odd seconds round up to DOS's two-second resolution.
const zones = [
  [undefined, [2023, 11, 14, 22, 13, 22]],
  ["", [2023, 11, 14, 22, 13, 22]],
  ["UTC", [2023, 11, 14, 22, 13, 22]],
  ["America/Chicago", [2023, 11, 14, 16, 13, 22]],
  ["Asia/Kolkata", [2023, 11, 15, 3, 43, 22]],
  ["Asia/Kathmandu", [2023, 11, 15, 3, 58, 22]],
  ["NPT-5:45", [2023, 11, 15, 3, 58, 22]],
] as const;

for (const destination of ["out.zip", "-"]) for (const strip of [false, true]) for (const encrypted of [false, true]) {
  test(`ZIP ${destination} ${strip ? "-X" : "UT extras"} ${encrypted ? "encrypted" : "plain"} uses concurrent command timezones`, async () => {
    const hostZone = process.env.TZ;
    await Promise.all(zones.map(async ([zone, expected]) => {
      const fs = createMemoryFuseFileSystem();
      const payload = new TextEncoder().encode("new");
      const mtimeNs = 1_700_000_001_900_000_000n;
      await writeFuseFile(fs, "/file", payload);
      await setattrFusePath(fs, "/file", { mtimeNs });
      const chunks: Uint8Array[] = [];
      let stderr = "";
      const signal = new AbortController().signal;
      const result = await createZipCommand({ zipHost: { entropy: async size => new Uint8Array(size).fill(7) } }).execute({
        command: "zip", args: [strip ? "-q0X" : "-q0", ...(encrypted ? ["-P", "secret"] : []), destination, "file"],
        cwd: "/", env: zone === undefined ? {} : { TZ: zone }, fs, signal,
        stdin: toByteSource(""), stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, `${zone}: ${stderr}`);
      const bytes = destination === "-" ? Buffer.concat(chunks) : Buffer.from(await readFuseFile(fs, "/out.zip"));
      const central = bytes.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
      assert.ok(central > 0);
      for (const offset of [10, central + 12]) {
        const time = bytes.readUInt16LE(offset), date = bytes.readUInt16LE(offset + 2);
        assert.deepEqual([1980 + (date >>> 9), (date >>> 5) & 15, date & 31, time >>> 11, (time >>> 5) & 63, (time & 31) * 2], expected, `${zone} header ${offset}`);
      }
      const limits = settings({});
      const archive = await readZipArchive(bytes, limits, signal);
      const entry = archive.entries[0]!;
      assert.deepEqual(await collectBytes(decodeZipEntry(entry, limits, signal, encrypted ? new TextEncoder().encode("secret") : undefined), { signal }), payload);
      if (!strip) assert.equal(entry.modified.getTime(), 1_700_000_001_000);
      else {
        assert.equal(entry.localExtra!.length, 0);
        assert.equal(entry.centralExtra!.length, 0);
      }
      assert.equal((await statFusePath(fs, "/file")).mtimeNs, mtimeNs);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), destination === "-" ? ["file"] : ["file", "out.zip"]);
    }));
    assert.equal(process.env.TZ, hostZone);
  });
}
