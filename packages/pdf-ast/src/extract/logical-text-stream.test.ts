import { mkdirFusePath, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import {expect,it} from 'vitest';
import {createMemoryFuseFileSystem} from '@poe-code/safe-fs';
import type {PdfDisplayList,PdfPlacedGlyph} from '../ast.js';
import {PdfRawTextIndex} from './raw-text-index.js';
import {extractPageFromDisplayList,formatExtractedPageText} from './text.js';
import {streamLogicalTextChunks} from './logical-text-stream.js';
const glyph=(unicode:string,x:number,y:number):PdfPlacedGlyph=>({unicode,charCode:65,bbox:[x,y,x+5,y+10],baselineY:y,advanceWidth:5,matrix:[1,0,0,1,x,y],fontSize:10,fontName:'Helvetica',color:{r:0,g:0,b:0}});
for(const rejoinHyphens of [true,false])it(`streams indexed logical text with hyphen joining=${rejoinHyphens}`,async()=>{
 const glyphs=[glyph('right',150,80),glyph('hyphen-',0,80),glyph('ation',0,65),glyph('next',150,65),glyph('😀'.repeat(8192),0,30)];
 const display:PdfDisplayList={pageIndex:0,width:200,height:200,rotation:0,glyphs,paths:[],images:[],operations:[],annotations:[]};
 const expected=formatExtractedPageText(extractPageFromDisplayList(display,{mode:'logical'}),{mode:'logical',rejoinHyphens});
 const fs=createMemoryFuseFileSystem();await mkdirFusePath(fs, '/scratch');const index=await PdfRawTextIndex.create(glyphs,{fs:fs,directory:'/scratch'},{mode:'logical',pageWidth:200});
 try{const decoder=new TextDecoder();let result='';for await(const bytes of streamLogicalTextChunks(index,{chunkBytes:17,rejoinHyphens})){expect(bytes.byteLength).toBeLessThanOrEqual(17);result+=decoder.decode(bytes,{stream:true});await Promise.resolve();}expect(result+decoder.decode()).toBe(expected);}finally{await index.close();}
 expect(await readFuseDirectory(fs, '/scratch')).toEqual([]);
});
it('crops complete words while preserving surviving block separators',async()=>{
 const fs=createMemoryFuseFileSystem();await mkdirFusePath(fs, '/scratch');const index=await PdfRawTextIndex.create([glyph('hyphen-',0,80),glyph('skip',100,65),glyph('ation',0,50)],{fs:fs,directory:'/scratch'});
 try{let result='';for await(const bytes of streamLogicalTextChunks(index,{crop:[0,0,20,100]}))result+=new TextDecoder().decode(bytes);expect(result).toBe('hyphen-\n\nation');}finally{await index.close();}
});
it('admits output scratch before reading and preserves cancellation identity',async()=>{
 const reason=new Error('cancelled'),controller=new AbortController();let pulls=0;
 const index={blocks():ReturnType<PdfRawTextIndex['blocks']>{pulls++;throw reason;}};
 await expect(async()=>{for await(const ignored of streamLogicalTextChunks(index,{maxWorkingBytes:0})){void ignored;}}).rejects.toMatchObject({code:'E_LIMIT'});expect(pulls).toBe(0);
 controller.abort(reason);await expect(async()=>{for await(const ignored of streamLogicalTextChunks(index,{signal:controller.signal})){void ignored;}}).rejects.toBe(reason);expect(pulls).toBe(0);
});
it('retires active word and hierarchy iterators after an early return',async()=>{
 let closed=0;const index={async *blocks(){try{yield {kind:'paragraph' as const,bbox:[0,0,5,10] as const,async *lines(){try{yield {bbox:[0,0,5,10] as const,baselineY:0,async *words(){try{yield {bbox:[0,0,5,10] as const,fontSize:10,async *text(){try{yield 'a'.repeat(4096);}finally{closed++;}}};}finally{closed++;}}};}finally{closed++;}}};}finally{closed++;}}};
 const stream=streamLogicalTextChunks(index,{chunkBytes:16});await stream.next();await stream.return();expect(closed).toBe(4);
});

for (const [prefix, continuation] of [["hyphen", "ation"], ["HN", "0-5)."], ["HN", "ABC"], ["caf", "é"]] as const) for (const hyphen of ["-", "\u00ad"]) for (const rejoinHyphens of [true, false, "soft"] as const) it(`joins ${prefix}${JSON.stringify(hyphen)} / ${continuation} with mode ${rejoinHyphens}`, async () => {
 const glyphs = [glyph(`${prefix}${hyphen}`, 0, 80), glyph(continuation, 0, 65)];
 const expected = rejoinHyphens === true || (rejoinHyphens === 'soft' && hyphen === '\u00ad') ? `${prefix}${continuation}` : `${prefix}${hyphen}\n${continuation}`;
 const display: PdfDisplayList = {pageIndex:0,width:200,height:200,rotation:0,glyphs,paths:[],images:[],operations:[],annotations:[]};
 expect(formatExtractedPageText(extractPageFromDisplayList(display,{mode:'logical'}),{mode:'logical',rejoinHyphens})).toBe(expected);
 const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/scratch');
 const index = await PdfRawTextIndex.create(glyphs,{fs:fs,directory:'/scratch'},{mode:'logical',pageWidth:200});
 try { let result = ''; for await (const bytes of streamLogicalTextChunks(index,{rejoinHyphens})) result += new TextDecoder().decode(bytes); expect(result).toBe(expected); }
 finally { await index.close(); }
});

it('orders each column region independently between spanning lines', async () => {
 const spanning = (text: string, y: number): PdfPlacedGlyph => ({...glyph(text, 70, y), bbox: [70, y, 130, y + 10]});
 const glyphs = [spanning('Title', 190), glyph('A', 0, 160), glyph('C', 150, 160), glyph('B', 0, 146), glyph('D', 150, 146), spanning('Middle', 110), glyph('E', 0, 80), glyph('F', 150, 80), glyph('G', 0, 60), glyph('H', 150, 60), spanning('Footer', 20)];
 const expected = ['Title', 'A', 'B', 'C', 'D', 'Middle', 'E', 'F', 'G', 'H', 'Footer'];
 const display: PdfDisplayList = {pageIndex:0,width:200,height:200,rotation:0,glyphs,paths:[],images:[],operations:[],annotations:[]};
 expect(extractPageFromDisplayList(display,{mode:'logical'}).blocks.flatMap(block => block.lines.map(line => line.text))).toEqual(expected);
 const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/scratch');
 const index = await PdfRawTextIndex.create(glyphs,{fs:fs,directory:'/scratch'},{mode:'logical',pageWidth:200});
 try {
  const actual = [];
  for await (const block of index.blocks()) for await (const line of block.lines()) {
   let text = '';
   for await (const word of line.words()) for await (const part of word.text()) text += part;
   actual.push(text);
  }
  expect(actual).toEqual(expected);
 } finally { await index.close(); }
 expect(await readFuseDirectory(fs, '/scratch')).toEqual([]);
});
