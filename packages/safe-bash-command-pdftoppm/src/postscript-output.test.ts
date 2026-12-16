import {readFileSync} from 'node:fs';
import {expect,it} from 'vitest';
import {PdfDocument,cosStream,cosDict,cosNumber,dictSet} from '@poe-code/pdf-ast';
import {runPdftocairoCli,runPdftocairoCliSync} from './index.js';

function vectorPage(){
 const doc=PdfDocument.create(),page=doc.addPage([20,20]);
 dictSet(page.pageDict,'Contents',doc.cos.allocateObject(cosStream(new TextEncoder().encode('q 2 2 10 10 re W n 1 0 0 rg 0 0 20 20 re f Q 0 0 1 RG 1 w 1 1 m 18 18 l S'))));
 return doc.save();
}
for(const run of [runPdftocairoCli,runPdftocairoCliSync])for(const format of ['ps','eps'])it(`${run.name} preserves original image samples in ${format}`,async()=>{
 const bytes=new Uint8Array(readFileSync(new URL('./fixtures/pdf-ast/pdfjs-cmykjpeg.pdf',import.meta.url)));
 const result=await run([`-${format}`,'-r','18','in.pdf','-'],new Map([['in.pdf',bytes]]));
 expect(result.exitCode).toBe(0);
 const output=new TextDecoder().decode(result.stdoutBytes);
 const images=PdfDocument.load(bytes).getPage(0).evaluateDisplayList().images;
 const programs=output.split('colorimage\n').slice(1);
 expect(programs.length).toBe(images.length);
 for (let index=0;index<images.length;index++) {
  const data=Buffer.from(programs[index]!.split('\ngrestore')[0]!,'hex');
  const image=images[index]!;
  expect(data.length).toBe(image.width*image.height*3);
  for(let pixel=0;pixel<image.width*image.height;pixel++)for(let channel=0;channel<3;channel++){
   if(data[pixel*3+channel]!==image.decodedRgba![pixel*4+channel])throw new Error(`Pixel mismatch at ${pixel}`);
  }
 }
});

for (const run of [runPdftocairoCli, runPdftocairoCliSync]) for (const format of ['ps', 'eps']) it(`${run.name} keeps native paths and text independent of fallback DPI in ${format}`, async () => {
 const doc = PdfDocument.load(vectorPage());
 doc.getPage(0).drawText('So', {x: 2, y: 5, size: 6});
 const bytes = doc.save();
 const outputs = [];
 for (const dpi of ['72', '144']) {
  const result = await run([`-${format}`, '-level3', '-r', dpi, 'in.pdf', '-'], new Map([['in.pdf', bytes]]));
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toBe('');
  const output = new TextDecoder().decode(result.stdoutBytes);
  expect(output).not.toContain('colorimage');
  expect(output).toContain('curveto');
  expect(output).toContain('clip');
  expect(output).toContain('stroke');
  expect(output).toContain('%%LanguageLevel: 3');
  outputs.push(output);
 }
 expect(outputs[0]).toBe(outputs[1]);
});

for (const level of [2,3]) it(`retains composited fallback pixels at language level ${level}`, async () => {
 const doc=PdfDocument.create(),page=doc.addPage([20,20]);
 dictSet(page.pageDict,'Resources',cosDict({ExtGState:cosDict({A:cosDict({ca:cosNumber(0.5)})})}));
 page.setRawContentStream('0 0 1 rg 0 0 20 20 re f /A gs 1 0 0 rg 5 5 10 10 re f');
 const bytes=doc.save(),result=await runPdftocairoCli(['-ps',`-level${level}`,'-r','72','in.pdf','-'],new Map([['in.pdf',bytes]]));
 expect(result.exitCode).toBe(0);
 const output=new TextDecoder().decode(result.stdoutBytes);
 expect(output).toContain(`%%LanguageLevel: ${level}`);
 const rgb=Buffer.from(output.split('colorimage\n')[1]!.split('\ngrestore')[0]!,'hex');
 const bitmap=page.renderToBitmap({dpi:72});
 expect(rgb.length).toBe(bitmap.width*bitmap.height*3);
 for(let pixel=0;pixel<bitmap.width*bitmap.height;pixel++)for(let channel=0;channel<3;channel++){
  if(rgb[pixel*3+channel]!==bitmap.data[pixel*4+channel])throw new Error(`Composite mismatch at ${pixel}`);
 }
});
