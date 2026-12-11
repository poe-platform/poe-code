import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, readFuseFile, setattrFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { RustWasmBash } from "./index.js";

// Python zipfile: stored "file" containing "archive", DOS 2024-01-02 12:04:06,
// and a standard UT mtime extra field in both headers. No host files are needed.
const seed = Buffer.from("UEsDBBQAAAAAAINgIlicXfzVBwAAAAcAAAAEAAkAZmlsZVVUBQABAAAAAGFyY2hpdmVQSwECFAMUAAAAAACDYCJYnF381QcAAAAHAAAABAAJAAAAAAAAAAAAgAEAAAAAZmlsZVVUBQABAAAAAFBLBQYAAAAAAQABADsAAAAyAAAAAAA=", "base64");
const stamps = [-2147483648, -1, 0, 1704197046, 1719921846, 2147483647];
const dates = {
  UTC: ["12-13-1901 20:45", "12-31-1969 23:59", "01-01-1970 00:00", "01-02-2024 12:04", "07-02-2024 12:04", "01-19-2038 03:14"],
  "America/Chicago": ["12-13-1901 14:45", "12-31-1969 17:59", "12-31-1969 18:00", "01-02-2024 06:04", "07-02-2024 07:04", "01-18-2038 21:14"],
  "Asia/Kathmandu": ["12-14-1901 02:27", "01-01-1970 05:29", "01-01-1970 05:30", "01-02-2024 17:49", "07-02-2024 17:49", "01-19-2038 08:59"],
};

for (const [TZ, expected] of [...Object.entries(dates), ["", dates.UTC]]) {
  test(`unzip extended timestamps honor ${TZ} in short and verbose listings`, async () => {
    const shell = new RustWasmBash({cwd: "/", env: {TZ}, forceNative: true});
    try {
      for (const [index, stamp] of stamps.entries()) {
        const bytes = Buffer.from(seed);
        bytes.writeInt32LE(stamp, 39);
        bytes.writeInt32LE(stamp, 105);
        await writeFuseFile(shell.fs, "/seed.zip", bytes);
        for (const flag of ["-l", "-v"]) {
          const result = await shell.exec(`unzip ${flag} seed.zip`);
          assert.equal(result.exitCode, 0, result.stderr);
          assert.equal(result.stderr, "");
          const row = result.stdout.split("\n").find(line => line.endsWith(" file"));
          assert.equal(row, flag === "-l"
            ? `        7  ${expected[index]}   file`
            : `       7  Stored        7   0% ${expected[index]} d5fc5d9c  file`, `${TZ}, ${stamp}, ${flag}`);
        }
        assert.deepEqual(Buffer.from(await readFuseFile(shell.fs, "/seed.zip")), bytes);
        const extracted = await shell.exec("unzip -oq seed.zip -d dest");
        assert.equal(extracted.exitCode, 0, extracted.stderr);
        assert.equal((await statFusePath(shell.fs, "/dest/file")).mtimeNs, BigInt(stamp) * 1000000000n);
      }
      // DOS timestamps already encode local wall time and must not shift again.
      const dos = Buffer.from(seed);
      dos.writeUInt16LE(0xcafe, 34);
      dos.writeUInt16LE(0xcafe, 100);
      await writeFuseFile(shell.fs, "/seed.zip", dos);
      for (const flag of ["-l", "-v"]) {
        const result = await shell.exec(`unzip ${flag} seed.zip`);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.ok(result.stdout.includes("01-02-2024 12:04"), result.stdout);
      }
    } finally { await shell.dispose(); }
  });
}

for (const [TZ, offsets] of [["UTC", [0, 0]], ["America/Chicago", [-21600, -18000]], ["Asia/Kathmandu", [20700, 20700]], ["", [0, 0]]]) {
  test(`unzip DOS timestamps use ${TZ} for extraction, update and freshen`, async () => {
    const shell = new RustWasmBash({cwd: "/", env: {TZ}, forceNative: true});
    try {
      await mkdirFusePath(shell.fs, "/dest");
      for (const [season, month] of [1, 7].entries()) {
        const bytes = Buffer.from(seed);
        bytes.writeUInt16LE(0xcafe, 34);
        bytes.writeUInt16LE(0xcafe, 100);
        const date = (2024 - 1980) << 9 | month << 5 | 2;
        bytes.writeUInt16LE(date, 12);
        bytes.writeUInt16LE(date, 64);
        await writeFuseFile(shell.fs, "/seed.zip", bytes);
        const stamp = BigInt(Date.UTC(2024, month - 1, 2, 12, 4, 6) / 1000 - offsets[season]);
        for (const flag of ["-uoq", "-foq", "-oq"]) {
          for (const delta of [-2n, 0n, 2n]) {
            await writeFuseFile(shell.fs, "/dest/file", Buffer.from("keep"));
            await setattrFusePath(shell.fs, "/dest/file", {mtimeNs: (stamp + delta) * 1000000000n});
            const result = await shell.exec(`unzip ${flag} seed.zip -d dest`);
            assert.equal(result.exitCode, 0, result.stderr);
            const replace = flag === "-oq" || delta < 0n;
            assert.equal(Buffer.from(await readFuseFile(shell.fs, "/dest/file")).toString(), replace ? "archive" : "keep", `${TZ}, ${month}, ${flag}, ${delta}`);
            assert.equal((await statFusePath(shell.fs, "/dest/file")).mtimeNs, (replace ? stamp : stamp + delta) * 1000000000n);
          }
        }
      }
    } finally { await shell.dispose(); }
  });
}
