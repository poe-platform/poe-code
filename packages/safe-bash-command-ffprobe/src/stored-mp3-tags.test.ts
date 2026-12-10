import { writeAudioMetadata } from "@poe-code/audio-ast";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import { probe } from "./probe.js";

function fixture(tags: Record<string,string>) {
  const audio = new Uint8Array(417 * 3); for (let i = 0; i < 3; i++) audio.set([255,251,144,0],i * 417);
  const tagged = writeAudioMetadata(audio, tags), bytes = new Uint8Array(tagged.length + 128); bytes.set(tagged);
  bytes.set(new TextEncoder().encode("TAGold title"),bytes.length-128);bytes[bytes.length-2]=7;bytes[bytes.length-1]=13;
  return bytes;
}
async function run(bytes: Uint8Array, writer: string, route: "retained" | "stream" | "stdin", extra: string[] = [], fallback = false) {
  const base = createMemoryFuseFileSystem(); await writeFuseFile(base, "/input.mp3", bytes);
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

  const args = ["-of", writer, "-show_streams", "-show_format", ...extra, route === "stdin" ? "-" : "/input.mp3"];
  const result = await createFfprobeCommand({ limits: { maxOutputBytes: 4000000 } }).execute({ command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: route === "stdin" ? chunks() : { async *[Symbol.asyncIterator]() {} }, stdout: { async write(chunk) { expect(closed).toBe(true); expect(opened).toBe(retired); output += decoder.decode(chunk, { stream: true }); } }, stderr: { async write(chunk) { throw new Error(new TextDecoder().decode(chunk)); } }
  });
  output += decoder.decode(); expect(result.exitCode).toBe(0); expect(output).toBe(fallback ? evalSyncFfprobe(bytes, args, () => bytes) : probe(bytes, args)); expect(opened).toBe(retired);
  expect((await readFuseDirectory(base, "/")).map(({ name, type }) => ({ name: new TextDecoder().decode(name), type }))).toEqual([{ name: "input.mp3", type: "file" }]);
  return output;
}
for (const route of ["retained", "stream", "stdin"] as const) for (const writer of ["json", "default", "flat", "compact", "csv"]) {
  it(`streams strict MP3 metadata and tags with ${writer} via ${route}`, async () => {
    await run(fixture({title:'  Écho😀, "Night"\n'.repeat(2000)+'\0ignored',artist:'artist',albumArtist:'album artist',comment:'note',TZZZ:'unknown'}),writer,route);
  });
}
it("spills MP3 tag records and preserves long canonical keys",async()=>{
  const tags:Record<string,string>={albumArtist:'first',title:'title'};
  for(let i=0;i<1500;i++)tags['T'+i.toString(36).padStart(3,'0')]='value'+i;
  await run(fixture(tags),'json','retained');
});
it("preserves configured writers and selected tags; rejects truncated MPEG frames",async()=>{
  const bytes=fixture({title:'one,two',artist:'artist'});
  for(const writer of ['json','csv:s=,','compact:s=|','default:nk=1:nw=1'])await run(bytes,writer,'retained',['-show_entries','format_tags=title,artist']);
  const broken=bytes.slice(0,-129);
  for(const route of ['retained','stream','stdin'] as const)await expect(run(broken,'json',route,[],true)).rejects.toThrow('Truncated MPEG frame');
});
it("preserves ffprobe's declared Xing byte-rate calculation", async()=>{
  const bytes=new Uint8Array(417*3);for(let i=0;i<3;i++)bytes.set([255,251,144,0],i*417);
  bytes.set(new TextEncoder().encode('Xing'),36);const view=new DataView(bytes.buffer);view.setUint32(40,3);view.setUint32(44,2);view.setUint32(48,1234);
  for(const route of ['retained','stream','stdin'] as const) {
    expect(JSON.parse(await run(bytes,'json',route)).streams[0].bit_rate).toBe('188956');
  }
});
for (const { header, frameSize, bitrate } of [
  { header: [255, 251, 148, 0], frameSize: 384, bitrate: '128000' },
  { header: [255, 251, 80, 0], frameSize: 208, bitrate: '64000' }
]) {
  it(`reports the declared ${bitrate} CBR MP3 stream bitrate with an Info header`, async () => {
    const bytes = new Uint8Array(frameSize * 3);
    for (let i = 0; i < 3; i++) bytes.set(header, i * frameSize);
    bytes.set(new TextEncoder().encode('Info'), 36);
    const view = new DataView(bytes.buffer);
    view.setUint32(40, 3);
    view.setUint32(44, 2);
    view.setUint32(48, bytes.length);
    for (const route of ['retained', 'stream', 'stdin'] as const) {
      const result = JSON.parse(await run(bytes, 'json', route));
      expect(result.streams[0].bit_rate).toBe(bitrate);
      expect(result.format.bit_rate).toBe(route === 'stdin' ? bitrate : String(Math.floor(bytes.length * 8 / (2 * 1152 / Number(result.streams[0].sample_rate)))));
    }
  });
}
it("replays globally unsynchronized ID3v2.3 values through the stored index",async()=>{
  const data=Uint8Array.from([0,...Array.from({length:20000},(_,i)=>i%2?255:65)]),frame=new Uint8Array(10+data.length);
  frame.set(new TextEncoder().encode('TIT2'));new DataView(frame.buffer).setUint32(4,data.length);frame.set(data,10);
  const physical=Uint8Array.from(Array.from(frame).flatMap(byte=>byte===255?[255,0]:[byte])),length=physical.length;
  const bytes=new Uint8Array(10+length+417*2);bytes.set([73,68,51,3,0,128,length>>>21&127,length>>>14&127,length>>>7&127,length&127]);bytes.set(physical,10);
  for(let i=0;i<2;i++)bytes.set([255,251,144,0],10+length+i*417);
  for(const route of ['retained','stream','stdin'] as const)await run(bytes,'json',route);
});
