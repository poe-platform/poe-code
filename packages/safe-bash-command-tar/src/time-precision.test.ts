import assert from "node:assert/strict";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, setattrFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, type FuseFileSystem } from "safe-bash-contracts";
import { createTarCommand } from "./index.js";
import reference from "./fixtures/time-precision-reference.json" with { type: "json" };
import negativeReference from "./fixtures/time-negative-reference.json" with { type: "json" };

async function run(fs: FuseFileSystem, args: string[], chunkSize: number, input = new Uint8Array()) {
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await createTarCommand().execute({
    command: "tar", args: values.args, argumentValues: values, cwd: "/", env: { LC_ALL: "C", TZ: "UTC" },
    fs: { ...fs, read(ino, fh, offset, length, options) { return fs.read(ino, fh, offset, Math.min(length, chunkSize), options); } },
    stdin: { async *[Symbol.asyncIterator]() { for (let offset = 0; offset < input.length; offset += chunkSize) yield input.subarray(offset, offset + chunkSize); } },
    signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

// Recorded with GNU tar 1.35, LC_ALL=C TZ=UTC, --format=pax and
// --newer-mtime: one nanosecond below is omitted; equal and above are included.
for (const [epoch, calendar, cutoff] of [
  ["@0", "1970-01-01 00:00:00.000000000 UTC", 0n],
  ["@-100.123456789", "1969-12-31 23:58:19.876543211 UTC", -100123456789n],
  ["@1700000000", "2023-11-14 22:13:20.000000000 UTC", 1700000000000000000n],
  ["@1700000000.123456789", "2023-11-14 22:13:20.123456789 UTC", 1700000000123456789n],
] as const) for (const date of [epoch, calendar]) for (const [delta, included] of [[-1n, false], [0n, true], [1n, true]] as const) {
  for (const chunkSize of [1, 65536]) test(`tar date selection ${date}, delta ${delta}ns, ${chunkSize}-byte chunks`, async () => {
    const fs = createMemoryFuseFileSystem();
    const mtimeNs = cutoff + delta;
    try {
      await writeFuseFile(fs, "/data", Buffer.from(reference.payload, "base64"));
      await setattrFusePath(fs, "/data", { mode: reference.mode, mtimeNs });
      assert.equal((await statFusePath(fs, "/data")).mtimeNs, mtimeNs);
      assert.deepEqual(await run(fs, ["--format=pax", "-cf", "output.tar", `--newer-mtime=${date}`, "data"], chunkSize),
        { exitCode: 0, stdout: "", stderr: "" });
      assert.deepEqual(await run(fs, ["-tf", "output.tar"], chunkSize),
        { exitCode: 0, stdout: included ? "data\n" : "", stderr: "" });
      const archive = await readFuseFile(fs, "/output.tar");
      if (included) assert.equal(archivedTime(archive), mtimeNs);
      else assert.ok(archive.every(byte => byte === 0), "empty archive contains only end markers and padding");
      assert.equal((await statFusePath(fs, "/data")).mtimeNs, mtimeNs);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/data")), Buffer.from(reference.payload, "base64"));
    } finally { await fs.destroy(); }
  });
}

// Inspect serialized archive fields independently of Tar's parser.
function archivedTime(bytes: Uint8Array): bigint {
  const archive = Buffer.from(bytes);
  let mtime: string | undefined;
  for (let offset = 0; offset < archive.length; ) {
    const header = archive.subarray(offset, offset + 512);
    const size = parseInt(header.subarray(124, 136).toString().replace(/\0.*$/u, "").trim(), 8);
    if (header[156] === 120) {
      const records = archive.subarray(offset + 512, offset + 512 + size).toString();
      mtime = /(?:^|\n)\d+ mtime=([^\n]+)\n/u.exec(records)?.[1];
    } else if (header[156] === 48) {
      assert.equal(header.subarray(0, 100).toString().replace(/\0.*$/u, ""), "data");
      assert.equal(parseInt(header.subarray(100, 108).toString(), 8), reference.mode);
      assert.deepEqual(archive.subarray(offset + 512, offset + 512 + size), Buffer.from(reference.payload, "base64"));
      if (mtime === undefined) return BigInt(`0o${header.subarray(136, 148).toString().replace(/\0.*$/u, "").trim()}`) * 1_000_000_000n;
      assert.match(mtime, /^-?\d+(?:\.\d{1,9})?$/u);
      const [whole, fraction = ""] = mtime.replace(/^-/, "").split(".");
      return (mtime.startsWith("-") ? -1n : 1n) * (BigInt(whole!) * 1_000_000_000n + BigInt(fraction.padEnd(9, "0")));
    }
    assert.ok(Number.isSafeInteger(size) && size >= 0, "valid member size");
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  assert.fail("missing data member");
}

for (const fixture of [...reference.cases, ...negativeReference.cases.map(fixture => ({
  ...fixture, stdout: fixture.listings.find(listing => listing.tz === "UTC" && listing.fullTime)!.stdout,
}))]) for (const chunkSize of [1, 65536]) {
  for (const route of ["file", "stdin"]) for (const stage of ["listing", "extraction", "roundtrip"]) {
    test(`tar preserves PAX ${fixture.stamp} in ${stage}, ${route}, ${chunkSize}-byte chunks`, async () => {
      const fs = createMemoryFuseFileSystem();
      const archive = gunzipSync(Buffer.from(fixture.archive, "base64"));
      try {
        await writeFuseFile(fs, "/input.tar", archive);
        const input = route === "stdin" ? "-" : "input.tar";
        if (stage === "listing") {
          assert.deepEqual(await run(fs, ["-tvf", input, "--full-time"], chunkSize, archive), { exitCode: 0, stdout: fixture.stdout, stderr: "" });
        } else {
          assert.deepEqual(await run(fs, ["-xpf", input], chunkSize, archive), { exitCode: 0, stdout: "", stderr: "" });
          if (stage === "extraction") {
            const stat = await statFusePath(fs, "/data");
            assert.equal(stat.mtimeNs, BigInt(fixture.mtimeNs));
            assert.equal(stat.atimeNs, BigInt(fixture.mtimeNs));
            assert.equal(stat.mode! & 0o7777, reference.mode);
            assert.equal(stat.nlink, BigInt(reference.nlink));
            assert.deepEqual(Buffer.from(await readFuseFile(fs, "/data")), Buffer.from(reference.payload, "base64"));
          } else {
            assert.deepEqual(await run(fs, ["--format=pax", "-cf", "output.tar", "data"], chunkSize), { exitCode: 0, stdout: "", stderr: "" });
            assert.equal(archivedTime(await readFuseFile(fs, "/output.tar")), BigInt(fixture.mtimeNs));
          }
        }
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input.tar")), archive);
      } finally { await fs.destroy(); }
    });
  }
  for (const source of ["metadata", "override"]) test(`tar creates exact PAX ${fixture.stamp} from ${source}, ${chunkSize}-byte chunks`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/data", Buffer.from(reference.payload, "base64"));
      await setattrFusePath(fs, "/data", { mode: reference.mode, mtimeNs: BigInt(fixture.mtimeNs) });
      assert.equal((await statFusePath(fs, "/data")).mtimeNs, BigInt(fixture.mtimeNs));
      if (source === "override") await setattrFusePath(fs, "/data", { mtimeNs: 0n });
      assert.deepEqual(await run(fs, ["--format=pax", "-cf", "output.tar", ...(source === "override" ? [`--mtime=@${fixture.stamp}`] : []), "data"], chunkSize), { exitCode: 0, stdout: "", stderr: "" });
      assert.equal(archivedTime(await readFuseFile(fs, "/output.tar")), BigInt(fixture.mtimeNs));
    } finally { await fs.destroy(); }
  });
}
