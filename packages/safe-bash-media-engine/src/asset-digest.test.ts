import {createHash} from 'node:crypto';
import {expect, it, vi} from 'vitest';
import {sha256} from 'safe-bash-checksum-engine/sha256';
import {digestAsset} from './asset-digest.js';

it.each([0, 1, 65535, 65536, 65537, 131073])('hashes %i asset bytes across reused offset views',async size=>{
 const bytes=Uint8Array.from({length:size},(_,index)=>index%251);
 const expected=createHash('sha256').update(bytes).digest('hex');
 async function* source(){
  const buffer=new Uint8Array(65539);
  for(let offset=0;offset<size;offset+=65537){
   const part=bytes.subarray(offset,offset+65537);
   buffer.set(part,1);
   yield buffer.subarray(1,part.length+1);
   buffer.fill(255);
  }
 }
 await expect(digestAsset(source(),size,'asset bound')).resolves.toBe(expected);
});

it.each(['read','bound','type'] as const)('releases Rust asset state after a %s failure',async mode=>{
 const create=sha256.create, hashes:ReturnType<typeof create>[]=[];
 const spy=vi.spyOn(sha256,'create').mockImplementation(()=>{
  const hash=create();hashes.push(hash);return hash;
 });
 const failure=new Error('source failed');let closed=false;
 async function* source(){
  try {
   yield Uint8Array.of(1,2,3);
   if(mode==='read')throw failure;
   yield mode==='bound'?Uint8Array.of(4):null as unknown as Uint8Array;
  }finally{closed=true;}
 }
 try {
  const result=digestAsset(source(),3,'asset bound');
  if(mode==='read')await expect(result).rejects.toBe(failure);
  else await expect(result).rejects.toThrow('asset bound');
  expect(closed).toBe(true);
  expect(hashes).toHaveLength(1);
  expect(()=>hashes[0]!.update(new Uint8Array())).toThrow('finalized or destroyed');
 }finally{spy.mockRestore();}
});
