import { mkdirFusePath, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import type {FuseFileSystem} from "@poe-code/safe-fs/contracts";
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { cosDict, cosName, cosNumber, cosString } from "@poe-code/pdf-ast";
import { base64Parts, cosJson, jsonChunks, jsonRecord } from "./json-output.js";

it("formats wide duplicate dictionaries and escaped strings exactly", async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); const signal = new AbortController().signal, expected: Record<string, unknown> = {}, node = cosDict({});
  for (let index = 0; index < 513; index++) { const name = `key${index % 257}`, value = index === 512 ? 'a'.repeat(4095) + '😀\n\t\u0000"\\' : index; node.entries.push({ key: cosName(name), value: typeof value === "string" ? cosString(value) : cosNumber(value) }); expected[`/${name}`] = typeof value === "string" ? `u:${value}` : value; }
  let writes = 0;
  const guarded = new Proxy(fs, { get(target, key) {
    if (key === "readFile" || key === "writeFile") return () => { throw new Error("Whole dictionary I/O"); };
    if(key === "write")return async(...nativeArgs:Parameters<NonNullable<FuseFileSystem["write"]>>)=>{const bytes=nativeArgs[3]; writes++; assert.ok(bytes.buffer.byteLength <= 16384); return fs.write!(...nativeArgs); };
    const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value;
  } });
  const chunks = []; for await (const bytes of jsonChunks(cosJson(node, { fs: guarded, directory: "/scratch" }, signal), signal)) { assert.ok(bytes.buffer.byteLength <= 16384); chunks.push(bytes); }
  assert.equal(Buffer.concat(chunks).toString(), JSON.stringify(expected, null, 2) + "\n"); assert.ok(writes > 0); assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
});

for (const length of [0, 1, 2, 3, 4095, 4096, 4097, 65537]) it(`encodes ${length} stream bytes across base64 boundaries`, async () => {
  const input = new Uint8Array(length); for (let i = 0; i < length; i++) input[i] = i % 251;
  async function* chunks() { for (let at = 0; at < length; at += 7) yield input.subarray(at, at + 7); }
  const signal = new AbortController().signal, output = [];
  for await (const bytes of jsonChunks(jsonRecord({ data: { kind: "text", parts: base64Parts(chunks(), signal) } }), signal)) output.push(bytes);
  assert.equal(Buffer.concat(output).toString(), JSON.stringify({ data: Buffer.from(input).toString("base64") }, null, 2) + "\n");
});

it("escapes lone surrogates at output buffer boundaries like JSON.stringify", async () => {
  const value = "a".repeat(4095) + "😀" + "b".repeat(4094) + "\ud800\udfff\ud800", chunks = [];
  for await (const chunk of jsonChunks(jsonRecord({ value }), new AbortController().signal)) chunks.push(chunk);
  assert.equal(Buffer.concat(chunks).toString(), JSON.stringify({ value }, null, 2) + "\n");
});

for (const [hex, expected] of [
  ["", "u:"],
  ["48656c6c6f", "u:Hello"],
  ["6108090a0c0d", "u:a\b\t\n\f\r"],
  ["636166e920", "u:café "],
  ["636166e9", "b:636166e9"],
  ["6162636400", "b:6162636400"],
  ["616263647f", "b:616263647f"],
  ["616263649f", "u:abcd�"],
  ["61626364ad", "b:61626364ad"],
  ["feff004865e5", "u:H日"],
  ["fffe4800e565", "u:H日"],
  ["efbbbf48e697a5", "u:H日"]
]) it(`preserves qpdf binary/text classification for ${hex}`, async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const node = cosString(Buffer.from(hex!, "hex")), chunks = [];
  for await (const chunk of jsonChunks(cosJson(node, { fs:fs, directory: "/" }, signal), signal)) chunks.push(chunk);
  assert.equal(JSON.parse(Buffer.concat(chunks).toString()), expected);
});
