import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { readFuseFile } from '@poe-code/safe-fs/runtime-core';
import { readZipArchiveEntries } from '@poe-code/office-package/zip-sync';
import { docx } from '@poe-platform/safe-bash-node-libraries';
import { createNodeCommand } from './index.js';

const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a2ioAAAAASUVORK5CYII=';
const svg='<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20" fill="#123456"/></svg>';

test('docx patches split text runs and drawing placeholders across body, headers and footers',async()=>{
  const fs=createMemoryFuseFileSystem();let stderr='',stdout='';
  try{
    const result=await createNodeCommand({libraries:[docx],limits:{operations:10000}}).execute({
      command:'node',args:['--input-type=module','-e',`
        const {Document,Packer,Paragraph,TextRun,Header,Footer,ImageRun,ImagePatch,PatchType,patchDetector,patchDocument}=require('docx');
        const fs=require('fs'),a=require('assert/strict');
        fs.writeFileSync('/old.png',Buffer.from(${JSON.stringify(png)},'base64'));fs.writeFileSync('/new.svg',${JSON.stringify(svg)});
        const picture=()=>new Paragraph({children:[new ImageRun({type:'png',data:fs.readFileSync('/old.png'),transformation:{width:40,height:20},altText:{name:'Logo',description:'Before {{logo}} after',title:'Picture'},link:'https://example.test/logo'})]});
        const document=new Document({sections:[{
          headers:{default:new Header({children:[new Paragraph('Header {{name}}'),picture()]})},
          footers:{default:new Footer({children:[new Paragraph('Footer {{name}}'),picture()]})},
          children:[new Paragraph({children:[new TextRun('Hello {{na'),new TextRun({text:'me}}!',bold:true})]}),picture()],
        }]});
        await require('stream/promises').pipeline(Packer.toStream(document),fs.createWriteStream('/template.docx'));
        const keys=await patchDetector({data:fs.createReadStream('/template.docx',{highWaterMark:31})});a.equal([...new Set(keys)].sort().join(','),'logo,name');
        const result=await patchDocument({data:fs.createReadStream('/template.docx',{highWaterMark:31}),outputType:'nodebuffer',
          patches:{name:{type:PatchType.PARAGRAPH,children:[new TextRun('café & 日本語')]},logo:new ImagePatch({type:'svg',data:fs.readFileSync('/new.svg'),fallback:{type:'png',data:fs.readFileSync('/old.png')},altText:{description:'Updated logo',title:'Updated title'}})},
        });fs.writeFileSync('/patched.docx',result);
        a.equal((await patchDetector({data:result})).length,0);
        try{await patchDocument({data:Buffer.from('invalid'),outputType:'nodebuffer',patches:{}});throw new Error('invalid document accepted');}catch(error){a.ok(error.message!=='invalid document accepted');}
        a.equal((await patchDetector({data:fs.readFileSync('/template.docx')})).includes('name'),true);console.log('template remains readable');
      `],fs,cwd:'/',env:{},signal:new AbortController().signal,stdin:toByteSource(''),
      stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}},
    });
    assert.equal(result.exitCode,0,stderr);assert.equal(stdout,'template remains readable\n');
    const entries=readZipArchiveEntries(await readFuseFile(fs,'/patched.docx'));
    for(const part of ['document','header1','footer1']){
      const xml=new TextDecoder().decode(entries.get(`word/${part}.xml`));
      assert.match(xml,/café &amp; 日本語/);assert.doesNotMatch(xml,/\{\{/);
      assert.match(xml,/descr="Updated logo"/);assert.match(xml,/title="Updated title"/);
      assert.match(xml,/cx="381000" cy="190500"/);assert.match(xml,/svgBlip/);
      const relationships=new TextDecoder().decode(entries.get(`word/_rels/${part}.xml.rels`));
      assert.match(relationships,/https:\/\/example.test\/logo/);assert.match(relationships,/\.svg/);assert.match(relationships,/\.png/);
    }
    const media=[...entries].filter(([name])=>name.startsWith('word/media/'));
    assert.ok(media.some(([name,bytes])=>name.endsWith('.svg')&&new TextDecoder().decode(bytes)===svg));
    assert.ok(media.some(([name,bytes])=>name.endsWith('.png')&&Buffer.from(bytes).toString('base64')===png));
  }finally{await fs.destroy();}
});
