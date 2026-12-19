import assert from "node:assert/strict";
import { test } from "node:test";
import { deflateSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import { inspectPng, pngChunk } from "./png.js";
import { inspectIcc } from "./icc.js";
import { Resources } from "./resources.js";
import { fixture } from "../tests/fixtures.js";

const signal = new AbortController().signal;
const fields = { desc: "ProfileDescription", cprt: "ProfileCopyright", dmnd: "DeviceMfgDesc", dmdd: "DeviceModelDesc" };

// ICC v4 mluc records contain a language/country, byte length and relative offset.
// ExifTool 13.59 ICC_Profile.pm uses the base tag only for en-US (lines 1328–1360).
function profile(records: readonly (readonly [string, string])[]): Buffer {
  const strings = records.map(([, value]) => Buffer.from(value, "utf16le").swap16());
  const mluc = Buffer.alloc(16 + records.length * 12 + strings.reduce((size, text) => size + text.length, 0));
  mluc.write("mluc");
  mluc.writeUInt32BE(records.length, 8);
  mluc.writeUInt32BE(12, 12);
  let offset = 16 + records.length * 12;
  records.forEach(([language], index) => {
    const record = 16 + index * 12, text = strings[index]!;
    mluc.write(language, record, 4, "ascii");
    mluc.writeUInt32BE(text.length, record + 4);
    mluc.writeUInt32BE(offset, record + 8);
    text.copy(mluc, offset);
    offset += text.length;
  });
  const header = Buffer.alloc(132 + Object.keys(fields).length * 12);
  header.writeUInt32BE(header.length + mluc.length);
  header.write("acsp", 36);
  header.writeUInt32BE(Object.keys(fields).length, 128);
  Object.keys(fields).forEach((signature, index) => {
    header.write(signature, 132 + index * 12);
    header.writeUInt32BE(header.length, 136 + index * 12);
    header.writeUInt32BE(mluc.length, 140 + index * 12);
  });
  return Buffer.concat([header, mluc]);
}

function png(icc: Uint8Array): Uint8Array {
  const base = fixture();
  return new Uint8Array(Buffer.concat([base.subarray(0, 33),
    pngChunk("iCCP", Buffer.concat([Buffer.from("Sample\0\0"), deflateSync(icc)])), base.subarray(33)]));
}

async function execute(bytes: Uint8Array, args: readonly string[]): Promise<Buffer> {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/image.png", bytes);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const cleanups: (() => void | Promise<void>)[] = [];
  const result = await createExiftoolCommand().execute({ command: "exiftool", args,
    fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
    registerCleanup(cleanup) { cleanups.push(cleanup); },
  });
  for (const cleanup of cleanups) await cleanup();
  assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
  assert.equal(Buffer.concat(stderr).toString(), "");
  assert.deepEqual(await readFuseFile(fs, "/image.png"), bytes);
  return Buffer.concat(stdout);
}

const french = ["frFR", "Profil français"] as const;
const english = ["enUS", "English profile"] as const;
const german = ["deDE", "Deutsches Profil"] as const;
for (const records of [[french, english], [english, french], [french, german], [german, french], [english]]) {
  test(`ICC localized fields retain every language: ${records.map(([language]) => language).join(", ")}`, async () => {
    const icc = profile(records), bytes = png(icc), before = bytes.slice();
    const expected = Object.fromEntries(Object.values(fields).flatMap(name => records.map(([language, value]) =>
      [name + (language === "enUS" ? "" : "-" + language.slice(0, 2) + "-" + language.slice(2)), value])));
    for (const args of [["-j", "image.png"], ["-j", ...Object.keys(expected).map(name => "-" + name), "image.png"]]) {
      const sync = evalSyncExiftool(undefined, args, () => bytes);
      assert.notEqual(sync, undefined);
      for (const output of [(await execute(bytes, args)).toString(), sync!]) {
        const [metadata] = JSON.parse(output) as Record<string, unknown>[];
        const localized = Object.fromEntries(Object.entries(metadata!).filter(([name]) =>
          Object.values(fields).some(base => name === base || name.startsWith(base + "-"))));
        assert.deepEqual(localized, expected);
      }
    }
    const sdk = createExiftoolArguments({files: ["image.png"], tags: Object.keys(expected), format: "json"}, {signal});
    assert.deepEqual(JSON.parse(evalSyncExiftool(undefined, sdk.args, () => bytes)!), [{SourceFile: "image.png", ...expected}]);
    assert.deepEqual(inspectPng(bytes, {signal}).tags.find(tag => tag.name === "ICC_Profile")?.raw, new Uint8Array(icc));
    assert.deepEqual(await execute(bytes, ["-b", "-ICC_Profile", "image.png"]), icc);
    assert.deepEqual(bytes, before);
  });
}

test("qualified ICC text stays a JSON string even when it looks numeric", async () => {
  const bytes = png(profile([["frFR", "123"]]));
  const args = ["-j", "-ProfileDescription-fr-FR", "image.png"];
  const expected = [{SourceFile: "image.png", "ProfileDescription-fr-FR": "123"}];
  assert.deepEqual(JSON.parse((await execute(bytes, args)).toString()), expected);
  assert.deepEqual(JSON.parse(evalSyncExiftool(undefined, args, () => bytes)!), expected);
});

test("ICC language codes use standard case and invalid codes retain the base tag", () => {
  const bytes = png(profile([["FRfr", "Profil français"], ["enus", "English profile"], ["\0\0\0\0", "Unknown language"]]));
  const tags = inspectPng(bytes, {signal}).tags.filter(tag => tag.name.startsWith("ProfileDescription"));
  assert.deepEqual(tags.map(tag => [tag.name, tag.value]), [
    ["ProfileDescription-fr-FR", "Profil français"], ["ProfileDescription", "English profile"], ["ProfileDescription", "Unknown language"],
  ]);
});

test("ICC validates localized records after English and charges shared string ranges", () => {
  const icc = profile([english, french]);
  const offset = icc.readUInt32BE(136);
  const malformed = Buffer.from(icc);
  malformed.writeUInt32BE(0xffffffff, offset + 36);
  assert.throws(() => inspectPng(png(malformed), {signal}), /Truncated ICC localized text/);
  icc.writeUInt32BE(icc.readUInt32BE(offset + 20), offset + 32);
  icc.writeUInt32BE(icc.readUInt32BE(offset + 24), offset + 36);
  const resources = new Resources({signal});
  const values: string[] = [];
  inspectIcc(icc, resources, (name, value) => { if (name.startsWith("ProfileDescription")) values.push(value); });
  assert.deepEqual(values, [english[1], english[1]]);
  for (const [kind, limit] of [["decoded", "maxDecodedBytes"], ["retained", "maxRetainedBytes"], ["work", "maxWork"]] as const) {
    assert.throws(() => inspectIcc(icc, new Resources({signal, [limit]: resources.usage[kind] - 1}), () => {}), /budget exceeded/);
  }
});
