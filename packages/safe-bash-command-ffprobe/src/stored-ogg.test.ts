import { oggAst, probeOggStreamMetadata, probeOggFlacSource, parseMp4, createSyntheticMp4 } from "@poe-code/mp4-ast";
import { parseAudio } from "@poe-code/audio-ast";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, formatFfprobeResultChunks } from "./media.js";
import { probe } from "./probe.js";

const encoder=new TextEncoder();
function join(parts:Uint8Array[]){const bytes=new Uint8Array(parts.reduce((n,p)=>n+p.length,0));let at=0;for(const part of parts){bytes.set(part,at);at+=part.length;}return bytes;}
function stream(serial:number,fields:string[],opus=true){
  const head=new Uint8Array(opus?19:30),view=new DataView(head.buffer);
  if(opus){head.set(encoder.encode('OpusHead'));head[8]=1;head[9]=2;view.setUint16(10,312,true);}else{head.set([1,...encoder.encode('vorbis')]);head[11]=2;view.setUint32(12,44100,true);head[29]=1;}
  const prefix=opus?encoder.encode('OpusTags'):Uint8Array.from([3,...encoder.encode('vorbis')]),count=new Uint8Array(8);new DataView(count.buffer).setUint32(4,fields.length,true);
  const comments=join([prefix,count,...fields.flatMap(field=>{const text=encoder.encode(field),size=new Uint8Array(4);new DataView(size.buffer).setUint32(0,text.length,true);return[size,text];}),...(opus?[]:[Uint8Array.of(1)])]);
  const pages:Uint8Array[]=[];let sequence=0;
  for(const [index,packet] of [head,comments,Uint8Array.of(1)].entries())for(let at=0;at<=packet.length;){
    const length=Math.min(65025,packet.length-at),last=length<65025,laces=Array.from({length:Math.floor(length/255)},()=>255);if(last)laces.push(length%255);
    const page=new Uint8Array(27+laces.length+length),v=new DataView(page.buffer);page.set([79,103,103,83,0,(index===0&&at===0?2:0)|(at?1:0)|(index===2&&last?4:0)]);
    v.setBigUint64(6,last?(index===2?48000n:0n):0xffffffffffffffffn,true);v.setUint32(14,serial,true);v.setUint32(18,sequence++,true);page[26]=laces.length;page.set(laces,27);page.set(packet.subarray(at,at+length),27+laces.length);
    let crc=0;for(const byte of page){crc^=byte<<24;for(let bit=0;bit<8;bit++)crc=crc<<1^(crc&0x80000000?0x04c11db7:0);}v.setUint32(22,crc>>>0,true);pages.push(page);at+=length;if(last)break;
  }return pages;
}
async function run(bytes:Uint8Array,route:'retained'|'stream'|'stdin',writer='json',extra:string[]=[],invalid=false,general=false,maxStreams?:number){
  const base=createMemoryFuseFileSystem();await writeFuseFile(base, '/input.ogg',bytes);let closed=false,opened=0,retired=0,output='',diagnostic='';const decoder=new TextDecoder();
  async function* chunks(){const borrowed=new Uint8Array(8191);try{for(let at=0;at<bytes.length;at+=borrowed.length){const length=Math.min(borrowed.length,bytes.length-at);borrowed.set(bytes.subarray(at,at+length));yield borrowed.subarray(0,length);}}finally{closed=true;}}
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

  const args=['-of',writer,'-show_streams','-show_format',...extra,route==='stdin'?'-':'/input.ogg'];
  const result=await createFfprobeCommand({limits:{maxOutputBytes:4000000,maxStreams}}).execute({command:'ffprobe',...createCommandArguments(args),cwd:'/',env:{},fs,signal:new AbortController().signal,stdin:route==='stdin'?chunks():{async *[Symbol.asyncIterator](){}},stdout:{async write(chunk){expect(closed).toBe(true);expect(opened-retired).toBeLessThanOrEqual(1);output+=decoder.decode(chunk,{stream:true});}},stderr:{async write(chunk){diagnostic+=new TextDecoder().decode(chunk);}}});
  output+=decoder.decode();expect(closed).toBe(true);expect(inputs.size).toBe(0);expect(retired).toBe(opened);expect((await readFuseDirectory(base, '/')).map(({ name, type }) => ({ name: new TextDecoder().decode(name), type }))).toEqual([{name:'input.ogg',type:'file'}]);
  if(invalid){expect(result.exitCode).toBe(1);expect(output).toBe('');if(maxStreams!==undefined)expect(diagnostic).toContain('maxStreams');}else{expect(result.exitCode,diagnostic).toBe(0);expect(output).toBe(general ? Array.from(formatFfprobeResultChunks(await probeOggFlacSource({ size: bytes.length, async read(offset, length) { return bytes.subarray(offset, offset + length); } }, {filename:route==='stdin'?'-':'/input.ogg',showPackets:extra.includes('-show_packets'),showFrames:extra.includes('-show_frames')}) ?? probeOggStreamMetadata(parseAudio(bytes).streams[0]!, bytes.length,{filename:route==='stdin'?'-':'/input.ogg',showPackets:extra.includes('-show_packets'),showFrames:extra.includes('-show_frames')}),{printFormat:writer,showFormat:true,showStreams:true,showPackets:extra.includes('-show_packets'),showFrames:extra.includes('-show_frames'),showChapters:false,showPrograms:false,countFrames:extra.includes('-count_frames'),countPackets:extra.includes('-count_packets')})).join('') : probe(bytes,args));}
  return output;
}
for (const route of ['retained', 'stdin', 'stream'] as const) {
  for (const explicit of [false, true]) {
    it(`preserves simultaneous Opus streams via ${route}, explicit=${explicit}`, async () => {
      const first = stream(7, ['title=first', 'artist=Alice']);
      const second = stream(8, ['title=second', 'artist=Bob']);
      const bytes = join([first[0]!, second[0]!, first[1]!, second[1]!, first[2]!, second[2]!]);
      for (const selector of [undefined, 'a:1', '1', 'a', 'a:2']) {
        const args = [...(explicit ? ['-f', 'ogg'] : []), ...(selector ? ['-select_streams', selector] : [])];
        const parsed = JSON.parse(await run(bytes, route, 'json', args));
        const inventory = [
          { index: 0, codec_name: 'opus', tags: { title: 'first', artist: 'Alice' } },
          { index: 1, codec_name: 'opus', tags: { title: 'second', artist: 'Bob' } }
        ];
        expect(parsed.streams.map(({ index, codec_name, tags }: typeof inventory[number]) => ({ index, codec_name, tags })))
          .toEqual(selector === 'a:2' ? [] : selector === 'a:1' || selector === '1' ? [inventory[1]] : inventory);
        expect(parsed.format.nb_streams).toBe(2);
      }
      const single = JSON.parse(await run(join(first), route, 'json', explicit ? ['-f', 'ogg'] : []));
      expect(single.streams).toHaveLength(1);
      expect(single.streams[0]).toMatchObject({ index: 0, codec_name: 'opus', tags: { title: 'first', artist: 'Alice' } });
      expect(single.format.nb_streams).toBe(1);
    });
  }
}
for(const route of ['retained','stdin','stream'] as const)for(const writer of ['json','default','flat','compact','csv'])it(`streams Ogg metadata via ${route}/${writer}`,async()=>{
  await run(join(stream(7,['title='+ 'é😀,"x"\n'.repeat(11000),'title=','title=other','artist=Alice','2=numeric'])),route,writer);
});
for (const route of ['retained', 'stdin', 'stream'] as const) {
  for (const opus of [false, true]) {
    it(`matches a later Ogg stream's indexed comments via ${route}, opus=${opus}`, async () => {
      const first = stream(7, ['title=first'], opus);
      const second = stream(8, ['language=eng', 'title=second', 'title=take:2', 'empty=', 'large=' + 'x'.repeat(70000)], opus);
      const bytes = join([first[0]!, second[0]!, first[1]!, ...second.slice(1, -1), first[2]!, second.at(-1)!]);
      for (const selector of ['m:language:eng', 'a:m:LANGUAGE', 'm:title:second;take:2', 'm:empty:', 'm:large', 'm:language:en', 'm:large:x', 'm:missing']) {
        const parsed = JSON.parse(await run(bytes, route, 'json', ['-f', 'ogg', '-select_streams', selector,
          '-show_entries', 'stream=index:stream_tags=language:format=nb_streams']));
        expect(parsed.streams).toEqual(['m:language:en', 'm:large:x', 'm:missing'].includes(selector)
          ? [] : [{ index: 1, tags: { language: 'eng' } }]);
        expect(parsed.format.nb_streams).toBe(2);
      }
    });
  }
}
it('preserves chained codecs, raw key casing and selected stream fields',async()=>{
  const bytes=join([...stream(7,['title=first','title=second','title=third']),...stream(2,['ARTIST=last'],false)]);
  for(const route of ['retained','stdin','stream'] as const){await run(bytes,route);await run(bytes,route,'csv:s=|',['-show_entries','stream=codec_name,duration:stream_tags=title,ARTIST:format=nb_streams,duration']);}
});
it('keeps global picture replacement semantics and validates decoded picture lengths',async()=>{
  const picture=new Uint8Array(70032);new DataView(picture.buffer).setUint32(28,70000);const text=Buffer.from(picture).toString('base64');
  const bytes=join([...stream(7,['METADATA_BLOCK_PICTURE=!!!']),...stream(2,['metadata_block_picture='+text])]);
  await run(bytes,'retained','json');await run(join(stream(7,['METADATA_BLOCK_PICTURE=!!!'])),'stdin','json',[],true);
});
it('spills Ogg stream/tag indexes while preserving numeric ordering and duplicates',async()=>{
  const fields=Array.from({length:1500},(_,i)=>'key'+i+'=value'+i);fields.push('3=three','1=one','key0=again');
  await run(join(stream(7,fields)),'retained');
});

it('preserves inherited raw field names and ignores the prototype setter',async()=>{
  const bytes=join(stream(7,['constructor=value','toString=','hasOwnProperty=owned','__defineGetter__=field','__proto__=ignored','title=normal']));
  await run(bytes,'retained');
});
it('preserves multiplexed and first-completed packet ordering',async()=>{
  const a=stream(7,['title=first']),b=stream(2,['TITLE=second'],false);
  await run(join([a[0]!,b[0]!,a[1]!,b[1]!,a[2]!,b[2]!]),'retained');
});
it('emits format-only and empty selected rows without collecting streams',async()=>{
  const bytes=join([...stream(7,['title=first']),...stream(8,['title=second'])]);
  for(const writer of ['json','flat','default'])await run(bytes,'retained',writer,['-select_streams','a:0','-show_entries','stream=:format=duration,nb_streams:format_tags']);
});

for(const route of ['retained','stdin','stream'] as const) for(const writer of ['json','default','flat','compact','csv']) it(`streams general Ogg records via ${route}/${writer}`,async()=>{
  const bytes=join([...stream(7,['title='+ 'text'.repeat(30000)]),...stream(8,['TITLE=second'],false)]);
  await run(bytes,route,writer,['-f','ogg','-show_packets','-show_frames','-count_packets','-count_frames'],false,true);
  await run(bytes,route,writer,['-show_packets','-show_frames'],false,true);
});
it('streams automatic and explicit Ogg FLAC without allocating encoded payloads',async()=>{
  const doc=parseMp4(createSyntheticMp4({includeAudio:true,frameCount:1}));const track=doc.tracks.find(track=>track.type==='audio')!;
  const bytes=oggAst().serialize({...doc,tracks:[{...track,decodedAudio:{sampleRate:48000,channels:1,channelData:[new Float32Array(100000)]}}]},{audioCodec:'flac'});
  for(const route of ['retained','stdin','stream'] as const){
    await run(bytes,route,'json',[],false,true);
    await run(bytes,route,'json',['-f','ogg','-show_packets','-show_frames'],false,true);
  }
});

for (const layout of ['simultaneous', 'chained'] as const) it(`enforces maxStreams for ${layout} retained Ogg serials`, async () => {
  const a = stream(7, []), b = stream(8, []);
  const bytes = join(layout === 'chained' ? [...a, ...b] : [a[0]!, b[0]!, a[1]!, b[1]!, a[2]!, b[2]!]);
  await run(bytes, 'retained', 'json', [], true, false, 1);
  await run(bytes, 'retained', 'json', [], false, false, 2);
});
it('admits one retained Ogg serial once across all its pages', async () => {
  await run(join(stream(7, [])), 'retained', 'json', [], false, false, 1);
});
