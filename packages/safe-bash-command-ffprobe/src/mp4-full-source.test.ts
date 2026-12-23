import { expect,it } from 'vitest';
import { createSyntheticMp4,probeMp4 } from '@poe-code/mp4-ast';
import { createMemoryFuseFileSystem, writeFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { createCommandArguments } from 'safe-bash-contracts/command';
import { createFfprobeCommand, formatFfprobeResult } from './media.js';

for(const writer of ['json','csv','compact','flat','default'])for(const fragmented of [false,true])for(const route of ['explicit','automatic','stdin','stream'])it(`reads MP4 full metadata ${writer}, through caller sources: ${route}, fragmented=${fragmented}`,async()=>{
  const bytes=createSyntheticMp4({frameCount:8,includeAudio:true,fragmented}),base=createMemoryFuseFileSystem();await writeFuseFile(base, '/input.mp4',bytes);
  let closed=0,output='',diagnostic='';
  const core = base;
  const inputs = new Set<Awaited<ReturnType<typeof core.open>>>(), active = new Set<Awaited<ReturnType<typeof core.open>>>();

  const fs = new Proxy(core, { get(target, key) {
    if (key === "openSnapshot" || key === "openReadRange") return undefined;
    if (key === "open") return async (...args: Parameters<typeof core.open>) => { const handle = await target.open(...args); inputs.add(handle); return handle; };
    if (key === "fileInfo") return async (...args: Parameters<NonNullable<typeof core.fileInfo>>) => {
      const info = await target.fileInfo!(...args); return inputs.has(args[1]) && route === "stream" ? { ...info, seekable: false } : info;
    };
    if (key === "read") return async (...args: Parameters<typeof core.read>) => {
      if (inputs.has(args[1])) { active.add(args[1]); if (route === "stream") args[3] = Math.min(args[3], 71); else expect(args[3]).toBeLessThanOrEqual(16384); }
      return target.read(...args);
    };

    if (key === "release") return async (...args: Parameters<typeof core.release>) => {
      inputs.delete(args[1]); if (active.delete(args[1])) { closed++; }  await target.release(...args);
    };
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  } });

  const args=[...(route==='explicit'?['-f','mp4']:[]),...['-show_streams','-show_format','-show_chapters','-count_frames','-count_packets','-show_packets','-show_frames'],'-of',writer,route==='stdin'?'-':'/input.mp4'];
  const result=await createFfprobeCommand().execute({command:'ffprobe',...createCommandArguments(args),cwd:'/',env:{},fs,signal:new AbortController().signal,stdin:{async *[Symbol.asyncIterator](){try{yield bytes;}finally{closed++;}}},stdout:{async write(chunk){expect(closed).toBe(1);output+=new TextDecoder().decode(chunk);}},stderr:{async write(chunk){diagnostic+=new TextDecoder().decode(chunk);}}});
  expect(result.exitCode,diagnostic).toBe(0);
  const expected = {...probeMp4(bytes,{filename:route==='stdin'?'-':'/input.mp4',showPackets:true,showFrames:true})};
  // Source readers emit physical demux order; resident probes group by track.
  expected.packets = [...expected.packets!].sort((a,b)=>Number(a.pos)-Number(b.pos));
  expect(output).toBe(formatFfprobeResult(expected,{printFormat:writer,showPackets:true,showFrames:true,showStreams:true,showFormat:true,showChapters:true,showPrograms:false,countFrames:true,countPackets:true}));
  expect(closed).toBe(1);expect((await readFuseDirectory(base, '/')).map(e=>new TextDecoder().decode(e.name))).toEqual(['input.mp4']);
});
