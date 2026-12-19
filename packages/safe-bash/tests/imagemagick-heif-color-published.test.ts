import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

// ImageMagick 7.1.2-37 Q8 reference: 2x2 AVIF with primary CICP 1/13/6/1
// and CLLI 1000,400. The second item is auxiliary alpha.
const input = Buffer.from("0000001c6674797061766966000000006d696631617669666d696166000001916d657461000000000000002168646c720000000000000000706963740000000000000000000000000000000034696c6f63000000004440000200010000000001b50001000000000000002500020000000001da000100000000000000120000003869696e6600000000000200000015696e66650200000000010000617630310000000015696e6665020000000002000061763031000000000e7069746d000000000001000000d069707270000000a96970636f0000000c6176314381000c0000000013636f6c726e636c780001000d0006800000001469737065000000000000000200000002000000107069786900000000030808080000000c636c6c6903e801900000000c6176314381001c000000000e7069786900000000010800000038617578430000000075726e3a6d7065673a6d706567423a636963703a73797374656d733a617578696c696172793a616c706861000000001f69706d6100000000000000020001058102030405000204860307880000001a69726566000000000000000e6175786c0002000100010000003f6d64617412000a08180036080868342032171000008a0cd29672c37f2269b4b9ad66ed6a12f34b9b0612000a0418003615320810000018dea29550", "hex");

// Read ISO BMFF properties independently of the production metadata reader.
// Only pitm's ipma associations count; alpha/thumbnail profiles must not pass.
function primaryColor(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const text = (start: number, end: number) => new TextDecoder().decode(bytes.subarray(start, end));
  const properties: { cicp?: number[]; clli?: number[] }[] = [];
  const associations = new Map<number, number[]>();
  let primary: number | undefined;
  function boxes(start: number, end: number, propertyList = false): void {
    for (let offset = start; offset < end;) {
      assert.ok(offset + 8 <= end);
      const size = view.getUint32(offset), type = text(offset + 4, offset + 8);
      assert.ok(size >= 8 && offset + size <= end, `valid ${type} box`);
      if (propertyList) {
        const property: (typeof properties)[number] = {};
        if (type === "colr" && text(offset + 8, offset + 12) === "nclx") {
          assert.ok(size >= 19);
          property.cicp = [view.getUint16(offset + 12), view.getUint16(offset + 14), view.getUint16(offset + 16), bytes[offset + 18]! >>> 7];
        } else if (type === "clli") {
          assert.equal(size, 12);
          property.clli = [view.getUint16(offset + 8), view.getUint16(offset + 10)];
        }
        properties.push(property);
      } else if (type === "meta" || type === "iprp" || type === "ipco") {
        boxes(offset + (type === "meta" ? 12 : 8), offset + size, type === "ipco");
      } else if (type === "pitm") {
        primary = bytes[offset + 8] === 0 ? view.getUint16(offset + 12) : view.getUint32(offset + 12);
      } else if (type === "ipma") {
        const wideIds = bytes[offset + 8] !== 0, wideProperties = (bytes[offset + 11]! & 1) !== 0;
        const count = view.getUint32(offset + 12);
        let cursor = offset + 16;
        for (let item = 0; item < count; item++) {
          const id = wideIds ? view.getUint32(cursor) : view.getUint16(cursor);
          cursor += wideIds ? 4 : 2;
          const length = bytes[cursor++]!, indexes: number[] = [];
          for (let index = 0; index < length; index++) {
            indexes.push(wideProperties ? view.getUint16(cursor) & 0x7fff : bytes[cursor]! & 0x7f);
            cursor += wideProperties ? 2 : 1;
          }
          associations.set(id, indexes);
        }
        assert.equal(cursor, offset + size);
      }
      offset += size;
    }
  }
  boxes(0, bytes.length);
  assert.notEqual(primary, undefined);
  const selected = associations.get(primary!);
  assert.ok(selected, "primary item has property associations");
  const result: (typeof properties)[number] = {};
  for (const index of selected) {
    if (index === 0) continue;
    assert.ok(index <= properties.length);
    const property = properties[index - 1]!;
    if (property.cicp) { assert.equal(result.cicp, undefined); result.cicp = property.cicp; }
    if (property.clli) { assert.equal(result.clli, undefined); result.clli = property.clli; }
  }
  return result;
}

for (const format of ["heic", "heif", "avif"]) {
  test(`bundled ImageMagick writes and preserves primary ${format} color metadata`, async () => {
    const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    try {
      assert.deepEqual(primaryColor(input), { cicp: [1, 13, 6, 1], clli: [1000, 400] });
      await writeFuseFile(fs, "/input.avif", input);
      for (const [defines, expected] of [
        ["", { cicp: [1, 13, 6, 1], clli: [1000, 400] }],
        ["-define heic:preserve-cicp=false -define heic:preserve-clli=false", {}],
        ["-define heic:preserve-cicp=false -define heic:preserve-clli=false -define heic:cicp=9/16/6/0 -define heic:clli=2000,600", { cicp: [9, 16, 6, 0], clli: [2000, 600] }]
      ] as const) {
        const result = await shell.exec(`magick /input.avif -quality 75 ${defines} /out.${format}`);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.deepEqual(primaryColor(await readFuseFile(fs, `/out.${format}`)), expected);
        const decoded = await shell.exec(`magick /out.${format} -format '%wx%h' info:`);
        assert.equal(decoded.exitCode, 0, decoded.stderr);
        assert.equal(decoded.stdout, "2x2");
      }
      // Fresh opaque pixels: absence of input metadata must still encode, while
      // explicit defines work through stdout and convert's shared implementation.
      const pixels = Uint8Array.from({ length: 8 * 6 * 3 }, (_, i) => (i * 37 + 13) % 256);
      await writeFuseFile(fs, "/input.pam", Buffer.concat([Buffer.from("P7\nWIDTH 8\nHEIGHT 6\nDEPTH 3\nMAXVAL 255\nTUPLTYPE RGB\nENDHDR\n"), pixels]));
      const baseline = await shell.exec(`magick /input.pam -quality 75 ${format}:-`);
      assert.equal(baseline.exitCode, 0, baseline.stderr);
      assert.equal(baseline.stderr, "");
      assert.deepEqual(primaryColor(baseline.stdoutBytes), {});
      for (const cicp of ["1/13/6/1", "9/16/6/0"]) {
        const result = await shell.exec(`convert /input.pam -quality 75 -define heic:cicp=${cicp} ${format}:-`);
        assert.equal(result.exitCode, 0, result.stderr);
        // ImageMagick 7 warns that convert is deprecated; its output remains valid.
        assert.deepEqual(primaryColor(result.stdoutBytes), { cicp: cicp.split("/").map(Number) });
      }
      for (const clli of ["1000,400", "0,65535"]) {
        const result = await shell.exec(`magick /input.pam -quality 75 -define heic:clli=${clli} ${format}:-`);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.deepEqual(primaryColor(result.stdoutBytes), { clli: clli.split(",").map(Number) });
      }
      for (const define of ["heic:cicp=65535/13/6/1", "heic:clli=65536,400"]) {
        const invalid = await shell.exec(`magick /input.pam -define ${define} ${format}:-`);
        assert.notEqual(invalid.exitCode, 0);
        assert.ok(invalid.stderr.length > 0);
      }
    } finally { await shell.dispose(); await fs.destroy(); }
  });
}
