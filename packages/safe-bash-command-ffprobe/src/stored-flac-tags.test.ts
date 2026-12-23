import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import { probe } from "./probe.js";

function fixture(groups: string[][]) {
  const encoder = new TextEncoder();
  const join = (parts: Uint8Array[]) => { const result = new Uint8Array(parts.reduce((n, part) => n + part.length, 0)); let at = 0; for (const part of parts) { result.set(part, at); at += part.length; } return result; };
  const u32 = (n: number) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n, true); return b; };
  const info = new Uint8Array(34); new DataView(info.buffer).setBigUint64(10, (48000n << 44n) | (1n << 41n) | (15n << 36n) | 96000n);
  const blocks = [info, ...groups.map(group => join([u32(0), u32(group.length), ...group.flatMap(text => { const bytes = encoder.encode(text); return [u32(bytes.length), bytes]; })]))];
  return join([encoder.encode("fLaC"), ...blocks.flatMap((bytes, i) => [Uint8Array.of((i ? 4 : 0) | (i === blocks.length - 1 ? 128 : 0), bytes.length >>> 16, bytes.length >>> 8 & 255, bytes.length & 255), bytes]), new Uint8Array(100000)]);
}
async function run(bytes: Uint8Array, writer: string, route: "retained" | "stream" | "stdin", extra: string[] = [], fallback = false) {
  const base = createMemoryFuseFileSystem(); await writeFuseFile(base, "/input.flac", bytes);
  let output = "", closed = false, opened = 0, retired = 0; const decoder = new TextDecoder();
  async function* chunks() { const borrowed = new Uint8Array(8191); try { for (let at = 0; at < bytes.length; at += borrowed.length) { const size = Math.min(borrowed.length, bytes.length - at); borrowed.set(bytes.subarray(at, at + size)); yield borrowed.subarray(0, size); } } finally { closed = true; } }
  const core = base;
  const inputs = new Set<Awaited<ReturnType<typeof core.open>>>(), active = new Set<Awaited<ReturnType<typeof core.open>>>();
  const scratch = new Set<Awaited<ReturnType<typeof core.open>>>();
  const fs = new Proxy(core, { get(target, key) {
    if (key === "openSnapshot" || key === "openReadRange") return undefined;
    if (key === "open") return async (...args: Parameters<typeof core.open>) => { const handle = await target.open(...args); inputs.add(handle); return handle; };
    if (key === "fileInfo") return async (...args: Parameters<NonNullable<typeof core.fileInfo>>) => {
      const info = await target.fileInfo!(...args); return inputs.has(args[1]) && route === "stream" ? { ...info, seekable: false } : info;
    };
    if (key === "read") return async (...args: Parameters<typeof core.read>) => {
      if (inputs.has(args[1])) { active.add(args[1]); if (route === "stream") args[3] = Math.min(args[3], 8191); else expect(args[3]).toBeLessThanOrEqual(16384); }
      return target.read(...args);
    };
    if (key === "createAnonymous") return async (...args: Parameters<NonNullable<typeof core.createAnonymous>>) => {
      const entry = await target.createAnonymous!(...args); scratch.add(entry.fh); opened++; return entry;
    };
    if (key === "release") return async (...args: Parameters<typeof core.release>) => {
      inputs.delete(args[1]); if (active.delete(args[1])) { closed = true; } if (scratch.delete(args[1])) retired++; await target.release(...args);
    };
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  } });

  const args = ["-of", writer, ...extra, route === "stdin" ? "-" : "/input.flac"];
  const result = await createFfprobeCommand({ limits: { maxOutputBytes: 4000000 } }).execute({ command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs, signal: new AbortController().signal,
    // Output backing can remain open while publishing; source and tag backing must be closed.
    stdin: route === "stdin" ? chunks() : { async *[Symbol.asyncIterator]() {} }, stdout: { async write(chunk) { expect(closed).toBe(true); expect(opened - retired).toBeLessThanOrEqual(1); output += decoder.decode(chunk, { stream: true }); } }, stderr: { async write(chunk) { throw new Error(new TextDecoder().decode(chunk)); } }
  });
  output += decoder.decode(); expect(result.exitCode).toBe(0); expect(output).toBe(fallback ? evalSyncFfprobe(bytes, args, () => bytes) : probe(bytes, args)); expect(opened).toBe(retired);
  expect((await readFuseDirectory(base, "/")).map(({ name, type }) => ({ name: new TextDecoder().decode(name), type }))).toEqual([{ name: "input.flac", type: "file" }]);
  return output;
}
it("prints normalized FLAC comment keys in flat command output", async () => {
  const bytes = fixture([["My Key=value", "x.y=with.punctuation", "a-b=ABC", "encoder=Lavf61.1.100"]]);
  expect(await run(bytes, "flat", "retained", ["-v", "error", "-show_entries", "format_tags"])).toBe(
    'format.tags.My_Key="value"\nformat.tags.x_y="with.punctuation"\nformat.tags.a_b="ABC"\nformat.tags.encoder="Lavf61.1.100"\n'
  );
});
for (const route of ["retained", "stream", "stdin"] as const) for (const writer of ["json", "default", "flat", "compact", "csv"]) {
  it(`stores FLAC keys and values with ${writer} via ${route}`, async () => {
    const bytes = fixture([["TITLE=first", "TITLE=", "TITLE=second", "DESCRIPTION=note", "COMMENT=other", "2=two", "1=one", "03=three", "ß=upper", "SS=duplicate", "BOM=\ufeffvalue", "ZERO=\0 keep  ", "EMPTY=", "EMPTY=new"], ["TITLE=replaced", "NEW=last"]]);
    await run(bytes, writer, route);
  });
}
it("spills long normalized keys, values and many key records", async () => {
  const bytes = fixture([["ß".repeat(80000) + "=" + "🙂\n\"".repeat(30000), ...Array.from({ length: 1500 }, (_, i) => `field${i}=value${i}`)]]);
  await run(bytes, "json", "retained");
});
it("preserves tag selection and configured separators", async () => {
  const bytes = fixture([["TITLE=one,two", "ARTIST=artist", "CUSTOM=more"]]);
  for (const writer of ["json", "csv:s=,", "compact:s=|", "default:nk=1:nw=1", "flat"]) await run(bytes, writer, "retained", ["-show_entries", "format_tags=title,CUSTOM"]);
});

it("keeps colliding normalized key hashes distinct across replacements", async () => {
  const bytes = fixture([["DIIGCEHWRH=first", "OTGHCXXXUZ=second", "DIIGCEHWRH=third"], ["OTGHCXXXUZ=replaced"]]);
  await run(bytes, "json", "retained");
});

it("keeps the media fallback when strict FLAC validation rejects the input", async () => {
  const bytes = fixture([["TITLE=valid tag before later failure"]]);
  // Declare a truncated comment block after its valid entry.
  bytes[45] = bytes[45]! + 1;
  for (const route of ["retained", "stream", "stdin"] as const) await run(bytes, "json", route, [], true);
});
it("preserves surrogate pairs across stored-key page boundaries", async () => {
  const key = "A" + "😀".repeat(10000), bytes = fixture([[key + "=value"]]);
  await run(bytes, "json", "retained");
  await run(bytes, "flat", "retained", ["-show_entries", "format_tags=" + key]);
});
