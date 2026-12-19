import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { runConvertCli, runMagickCli } from "./index.js";

// Recorded ImageMagick 7.1.2-37 AVIF: primary CICP 1/13/6/1 and CLLI 1000,400.
const avif = Buffer.from("0000001c6674797061766966000000006d696631617669666d696166000001916d657461000000000000002168646c720000000000000000706963740000000000000000000000000000000034696c6f63000000004440000200010000000001b50001000000000000002500020000000001da000100000000000000120000003869696e6600000000000200000015696e66650200000000010000617630310000000015696e6665020000000002000061763031000000000e7069746d000000000001000000d069707270000000a96970636f0000000c6176314381000c0000000013636f6c726e636c780001000d0006800000001469737065000000000000000200000002000000107069786900000000030808080000000c636c6c6903e801900000000c6176314381001c000000000e7069786900000000010800000038617578430000000075726e3a6d7065673a6d706567423a636963703a73797374656d733a617578696c696172793a616c706861000000001f69706d6100000000000000020001058102030405000204860307880000001a69726566000000000000000e6175786c0002000100010000003f6d64617412000a08180036080868342032171000008a0cd29672c37f2269b4b9ad66ed6a12f34b9b0612000a0418003615320810000018dea29550", "hex");
const pam = Buffer.concat([Buffer.from("P7\nWIDTH 2\nHEIGHT 2\nDEPTH 3\nMAXVAL 255\nTUPLTYPE RGB\nENDHDR\n"), Buffer.from([255, 0, 0, 0, 255, 0, 0, 0, 255, 128, 128, 128])]);

// Inspect ISO BMFF associations independently of the product's metadata reader.
function primaryMetadata(bytes: Uint8Array) {
  const data = Buffer.from(bytes);
  type Box = { type: string; start: number; end: number };
  function boxes(start: number, end: number): Box[] {
    const result: Box[] = [];
    while (start < end) {
      const size = data.readUInt32BE(start);
      expect(size).toBeGreaterThanOrEqual(8);
      expect(start + size).toBeLessThanOrEqual(end);
      result.push({ type: data.toString("ascii", start + 4, start + 8), start: start + 8, end: start + size });
      start += size;
    }
    return result;
  }
  const meta = boxes(0, data.length).find(box => box.type === "meta")!;
  const children = boxes(meta.start + 4, meta.end);
  const pitm = children.find(box => box.type === "pitm")!;
  const primary = data[pitm.start] === 0 ? data.readUInt16BE(pitm.start + 4) : data.readUInt32BE(pitm.start + 4);
  const iprp = children.find(box => box.type === "iprp")!;
  const properties = boxes(iprp.start, iprp.end), ipco = properties.find(box => box.type === "ipco")!, ipma = properties.find(box => box.type === "ipma")!;
  const entries = boxes(ipco.start, ipco.end), selected: Box[] = [];
  const wide = Boolean(data[ipma.start + 3]! & 1), version = data[ipma.start];
  let offset = ipma.start + 8;
  for (let count = data.readUInt32BE(ipma.start + 4); count > 0; count--) {
    const id = version === 0 ? data.readUInt16BE(offset) : data.readUInt32BE(offset);
    offset += version === 0 ? 2 : 4;
    const associations = data[offset++]!;
    for (let i = 0; i < associations; i++) {
      const index = wide ? data.readUInt16BE(offset) & 0x7fff : data[offset]! & 0x7f;
      offset += wide ? 2 : 1;
      if (id === primary && index) selected.push(entries[index - 1]!);
    }
  }
  const result: Record<string, number[]> = {};
  for (const box of selected) {
    if (box.type === "clli") {
      expect(box.end - box.start).toBe(4);
      expect(result.clli).toBeUndefined();
      result.clli = [data.readUInt16BE(box.start), data.readUInt16BE(box.start + 2)];
    }
    if (box.type === "colr" && data.toString("ascii", box.start, box.start + 4) === "nclx") {
      expect(result.cicp).toBeUndefined();
      result.cicp = [data.readUInt16BE(box.start + 4), data.readUInt16BE(box.start + 6), data.readUInt16BE(box.start + 8), data[box.start + 10]! >>> 7];
    }
  }
  return result;
}

it("qualifies the recorded metadata fixture", () => {
  expect(primaryMetadata(avif)).toEqual({ cicp: [1, 13, 6, 1], clli: [1000, 400] });
});

for (const retained of [false, true]) for (const format of ["heic", "heif", "avif"]) {
  async function convert(input: Buffer, defines: string[]) {
    const files = new Map([["/in", input]]), filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    const argv = ["/in", "-quality", "75", ...defines.flatMap(value => ["-define", value]), `/out.${format}`];
    if (retained) await writeFuseFile(filesystem, "/in", input);
    const result = retained ? await runMagickCli(argv, { filesystem, cwd: "/" }) : await runConvertCli(argv, files);
    return { result, bytes: result.exitCode === 0 ? retained ? await readFuseFile(filesystem, `/out.${format}`) : files.get(`/out.${format}`)! : undefined };
  }
  it(`writes primary content-light metadata (${format}, retained=${retained})`, async () => {
    for (const clli of [undefined, "1000,400", "0,65535"]) {
      const { result, bytes } = await convert(pam, clli === undefined ? [] : [`heic:clli=${clli}`]);
      expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
      expect(primaryMetadata(bytes!).clli).toEqual(clli?.split(",").map(Number));
    }
  });
  it(`preserves, drops and overrides input HDR metadata (${format}, retained=${retained})`, async () => {
    for (const mode of ["preserve", "drop", "override"]) {
      const defines = mode === "preserve" ? [] : ["heic:preserve-cicp=false", "heic:preserve-clli=false"];
      if (mode === "override") defines.push("heic:cicp=9/16/6/0", "heic:clli=2000,600");
      const { result, bytes } = await convert(avif, defines);
      expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
      expect(primaryMetadata(bytes!)).toEqual(mode === "preserve" ? { cicp: [1, 13, 6, 1], clli: [1000, 400] }
        : mode === "override" ? { cicp: [9, 16, 6, 0], clli: [2000, 600] } : {});
    }
  });
  it(`rejects out-of-range content light (${format}, retained=${retained})`, async () => {
    const { result } = await convert(pam, ["heic:clli=65536,400"]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("heic:clli");
  });
}

for (const retained of [false, true]) {
  it(`keeps metadata overrides local to each -write (retained=${retained})`, async () => {
    const files = new Map([["/in.avif", avif]]), filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    if (retained) await writeFuseFile(filesystem, "/in.avif", avif);
    const args = ["/in.avif", "-define", "heic:clli=2000,600", "-write", "/copy.avif", "+define", "heic:clli", "/out.avif"];
    expect(await runConvertCli(args, retained ? { filesystem, cwd: "/" } : files))
      .toEqual({ exitCode: 0, stdout: "", stderr: "" });
    for (const [path, expected] of [["/copy.avif", [2000, 600]], ["/out.avif", [1000, 400]]] as const)
      expect(primaryMetadata(retained ? await readFuseFile(filesystem, path) : files.get(path)!).clli).toEqual(expected);
  });
}
