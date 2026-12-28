import assert from "node:assert/strict";
import test from "node:test";
import { settings } from "safe-bash-io-engine/commands/archive/internal";
import { makeZipEntry, readZipArchive, writeZipArchive, updateZipExtras, type ZipEntry } from "./zip-format.js";

const limits = settings({});
const signal = new AbortController().signal;
const modified = new Date("2023-11-14T22:13:20Z");
const accessed = new Date("2023-11-14T22:15:00Z");
const unknown = Uint8Array.from([0xef, 0xbe, 3, 0, 42, 43, 44]);

async function original(identifier: number) {
  const entry = await makeZipEntry("report.txt", new TextEncoder().encode("old\n"), {
    modified, accessed, mode: 0o100644, directory: false, symlink: false,
  }, limits, signal, 0);
  const extra = new Uint8Array(20 + unknown.length);
  const view = new DataView(extra.buffer);
  view.setUint16(0, identifier, true);
  view.setUint16(2, 16, true);
  view.setInt32(4, accessed.getTime() / 1000, true);
  view.setInt32(8, modified.getTime() / 1000, true);
  view.setUint16(12, 501, true);
  view.setUint16(14, 20, true);
  extra.set([0xde, 0xad, 0xbe, 0xef], 16);
  extra.set(unknown, 20);
  entry.localExtra = extra;
  entry.centralExtra = extra;
  return reopen(entry);
}

async function replacement(date: string, access?: string) {
  return makeZipEntry("report.txt", new TextEncoder().encode("updated\n"), {
    modified: new Date(date), ...(access === undefined ? {} : { accessed: new Date(access) }),
    mode: 0o100644, directory: false, symlink: false,
  }, limits, signal, 0);
}

async function reopen(entry: ZipEntry) {
  return (await readZipArchive(await writeZipArchive({ entries: [entry], comment: new Uint8Array() }, limits, signal), limits, signal)).entries[0]!;
}

function field(extra: Uint8Array, identifier: number) {
  const view = new DataView(extra.buffer, extra.byteOffset, extra.byteLength);
  for (let offset = 0; offset < extra.length;) {
    const next = offset + 4 + view.getUint16(offset + 2, true);
    if (view.getUint16(offset, true) === identifier) return extra.slice(offset, next);
    offset = next;
  }
  return undefined;
}

for (const identifier of [0x000d, 0x5855]) {
  for (const [date, access, retained] of [
    ["2026-12-26T12:34:56Z", "2026-12-26T12:35:00Z", true],
    ["2038-01-19T03:14:07Z", "2038-01-19T03:14:07Z", true],
    ["2038-01-19T03:14:08Z", "2038-01-19T03:14:08Z", false],
    ["2040-12-26T12:34:56Z", "2040-12-26T12:35:00Z", false],
    ["2026-12-26T12:34:56Z", "2038-01-19T03:14:08Z", false],
    ["2026-12-26T12:34:56Z", "1901-12-13T20:45:52Z", true],
    ["2026-12-26T12:34:56Z", "1901-12-13T20:45:51Z", false],
    ["2026-12-26T12:34:56Z", undefined, false],
    ["2040-12-26T12:34:56Z", undefined, false],
  ] as const) {
    test(`ZIP ${identifier.toString(16)} update replaces legacy times: ${date}, ${access ?? "no access time"}`, async () => {
      const previous = await original(identifier);
      const beforeLocal = previous.localExtra!.slice();
      const beforeCentral = previous.centralExtra!.slice();
      const fresh = await replacement(date, access);
      const result = await reopen(updateZipExtras(fresh, previous, "all", limits));
      const control = await reopen(fresh);
      assert.equal(result.modified.getTime(), fresh.modified.getTime());
      assert.equal(result.accessed?.getTime(), control.accessed?.getTime());
      assert.deepEqual(result.data, fresh.data);
      assert.equal(result.uid, 501);
      assert.equal(result.gid, 20);
      for (const extra of [result.localExtra!, result.centralExtra!]) {
        assert.deepEqual(field(extra, 0xbeef), unknown, "unrelated extras survive");
        const legacy = field(extra, identifier);
        if (retained) {
          assert.ok(legacy, "representable legacy times are retained");
          const view = new DataView(legacy.buffer);
          assert.equal(view.getInt32(8, true) * 1000, fresh.modified.getTime());
          assert.equal(view.getInt32(4, true) * 1000, fresh.accessed!.getTime());
          assert.deepEqual(legacy.subarray(12), beforeLocal.subarray(12, 20), "owner IDs and trailing legacy data survive");
        } else {
          assert.equal(legacy, undefined, "legacy times cannot represent the replacement");
        }
      }
      assert.deepEqual(previous.localExtra, beforeLocal, "previous local metadata is not mutated");
      assert.deepEqual(previous.centralExtra, beforeCentral, "previous central metadata is not mutated");
    });
  }

  for (const date of ["2026-12-26T12:34:56Z", "2040-12-26T12:34:56Z"]) {
    test(`ZIP ${identifier.toString(16)} update uses replacement owner IDs for ${date}`, async () => {
      const fresh = await replacement(date, date);
      fresh.uid = 123456;
      fresh.gid = 234567;
      const result = await reopen(updateZipExtras(fresh, await original(identifier), "all", limits));
      assert.equal(result.uid, fresh.uid);
      assert.equal(result.gid, fresh.gid);
    });

    for (const mode of ["fresh", "strip"] as const) {
      test(`ZIP ${identifier.toString(16)} ${date} ${mode} control`, async () => {
        const fresh = await replacement(date, date);
        const result = await reopen(mode === "fresh" ? fresh : updateZipExtras(fresh, await original(identifier), "strip", limits));
        assert.equal(result.modified.getTime(), fresh.modified.getTime());
        assert.deepEqual(result.data, fresh.data);
      });
    }
  }

  for (const placement of ["local", "central"] as const) {
    test(`ZIP ${identifier.toString(16)} removes obsolete ${placement}-only times without inventing owner IDs`, async () => {
      const previous = await original(identifier);
      previous[placement === "local" ? "centralExtra" : "localExtra"] = new Uint8Array();
      const fresh = await replacement("2040-12-26T12:34:56Z");
      const result = await reopen(updateZipExtras(fresh, previous, "all", limits));
      assert.equal(result.modified.getTime(), fresh.modified.getTime());
      assert.equal(result.accessed, undefined);
      assert.equal(result.uid, placement === "local" ? 501 : undefined);
      assert.equal(result.gid, placement === "local" ? 20 : undefined);
    });
  }

  test(`ZIP ${identifier.toString(16)} removal preserves resolved Info-ZIP owner precedence`, async () => {
    const previous = await original(identifier);
    const owner = Uint8Array.from([0x55, 0x78, 4, 0, 0, 0, 0xff, 0xff]);
    for (const extra of [Buffer.concat([previous.localExtra!, owner]), Buffer.concat([owner, previous.localExtra!])]) {
      const prior = await reopen({
        ...previous, localExtra: extra, centralExtra: extra,
      });
      const result = await reopen(updateZipExtras(await replacement("2040-12-26T12:34:56Z"), prior, "all", limits));
      assert.equal(result.uid, prior.uid);
      assert.equal(result.gid, prior.gid);
      assert.deepEqual(field(result.localExtra!, 0x7855), owner);
    }
  });
}
