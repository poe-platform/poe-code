import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { readFuseFile } from '@poe-code/safe-fs/runtime-core';
import { readZipArchiveEntries } from '@poe-code/office-package/zip-sync';
import { baseline } from '@poe-platform/safe-bash-node-libraries';
import { createNodeCommand } from './index.js';

const source=`
  const pptx=new (require('pptxgenjs'))();pptx.layout='LAYOUT_WIDE';pptx.title='Prepared chart deck';
  pptx.defineSlideMaster({title:'REPORT',background:{color:'FFFFFF'},objects:[{text:{text:'Quarterly report',options:{x:0.5,y:0.2,w:5,h:0.4,fontSize:16}}}]});
  pptx.addSection({title:'Charts'});
  const slide=pptx.addSlide({masterName:'REPORT',sectionTitle:'Charts'});
  slide.addChart([
    {type:pptx.ChartType.bar,data:[{name:'Revenue & costs',labels:['Q1 café','Q2 日本語','Q3 😀'],values:[12.5,-3,0]}]},
    {type:pptx.ChartType.line,data:[{name:'Target',labels:['Q1 café','Q2 日本語','Q3 😀'],values:[10,11,12]}],options:{secondaryValAxis:true,secondaryCatAxis:true}},
  ],{x:0.5,y:1,w:8,h:5,showLegend:true,showTitle:true,title:'Revenue & target',showValue:true});
  slide.addText('Reference',{x:9,y:1,w:2,h:0.4,hyperlink:{url:'https://example.com/report?a=1&b=2'}});
  slide.addNotes('Speaker notes — 日本語 & café');
  pptx.addSlide({sectionTitle:'Charts'}).addChart(pptx.ChartType.pie,[{name:'Share',labels:['One','Two'],values:[25,75]}],{x:1,y:1,w:5,h:4,showPercent:true});
`;

test('PptxGenJS writes combo and pie charts with editable embedded XLSX data, masters and notes',async()=>{
  const fs=createMemoryFuseFileSystem();let stderr='';
  try {
    const result=await createNodeCommand({libraries:baseline,limits:{operations:10000}}).execute({
      command:'node',args:['--input-type=module','-e',source+`await pptx.writeFile({fileName:'/charts.pptx',compression:true});`],
      fs,cwd:'/',env:{},signal:new AbortController().signal,stdin:toByteSource(''),stdout:{async write(){}},stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}},
    });
    assert.equal(result.exitCode,0,stderr);
    const entries=readZipArchiveEntries(await readFuseFile(fs,'/charts.pptx'));
    const charts=[...entries].filter(([name])=>name.startsWith('ppt/charts/chart')&&name.endsWith('.xml'));
    assert.equal(charts.length,2);
    const combo=charts.map(([,bytes])=>new TextDecoder().decode(bytes)).find(xml=>xml.includes('<c:barChart>'))!;
    assert.ok(combo);assert.match(combo,/<c:lineChart>/);assert.match(combo,/Revenue &amp; costs/);assert.match(combo,/Q2 日本語/);assert.match(combo,/<c:v>-3<\/c:v>/);
    assert.ok(charts.some(([,bytes])=>new TextDecoder().decode(bytes).includes('<c:pieChart>')));
    const workbooks=[...entries].filter(([name])=>name.startsWith('ppt/embeddings/')&&name.endsWith('.xlsx'));
    assert.equal(workbooks.length,2);
    const {default:ExcelJS}=await import('exceljs');const rows:unknown[][]=[];
    for(const [,bytes]of workbooks){const book=new ExcelJS.Workbook();await book.xlsx.load(bytes);book.eachSheet(sheet=>sheet.eachRow(row=>rows.push(row.values as unknown[])));}
    assert.ok(rows.some(row=>row.includes('Q1 café')&&row.includes(12.5)&&row.includes(10)));
    assert.ok(rows.some(row=>row.includes('Q2 日本語')&&row.includes(-3)&&row.includes(11)));
    assert.ok(rows.some(row=>row.includes('Two')&&row.includes(75)));
    assert.ok([...entries].some(([name,bytes])=>name.startsWith('ppt/slideLayouts/')&&new TextDecoder().decode(bytes).includes('Quarterly report')));
    assert.match(new TextDecoder().decode(entries.get('ppt/notesSlides/notesSlide1.xml')),/Speaker notes — 日本語 &amp; café/);
    assert.match(new TextDecoder().decode(entries.get('ppt/slides/_rels/slide1.xml.rels')),/https:\/\/example.com\/report\?a=1&amp;b=2/);
  } finally {await fs.destroy();}
});

test('React icons embed unchanged SVG in PptxGenJS and match its native Node PNG fallback',async()=>{
  const fs=createMemoryFuseFileSystem();let stderr='';
  try {
    const result=await createNodeCommand({libraries:baseline}).execute({
      command:'node',args:['--input-type=module','-e',`
        const React=require('react'),{renderToStaticMarkup}=require('react-dom/server'),{FaCheckCircle}=require('react-icons/fa'),fs=require('fs');
        const svg=renderToStaticMarkup(React.createElement(FaCheckCircle,{size:64,color:'#247a42',title:'Ready & verified'}));fs.writeFileSync('/icon.svg',svg);
        const pptx=new (require('pptxgenjs'))();pptx.addSlide().addImage({data:'image/svg+xml;base64,'+Buffer.from(svg).toString('base64'),x:1,y:1,w:1,h:1});
        await pptx.writeFile({fileName:'/icons.pptx',compression:true});
      `],fs,cwd:'/',env:{},signal:new AbortController().signal,stdin:toByteSource(''),stdout:{async write(){}},stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}},
    });
    assert.equal(result.exitCode,0,stderr);
    const svg=await readFuseFile(fs,'/icon.svg'),entries=readZipArchiveEntries(await readFuseFile(fs,'/icons.pptx'));
    const image=[...entries].find(([name])=>name.startsWith('ppt/media/')&&name.endsWith('.svg'));
    assert.ok(image);assert.deepEqual(image[1],svg);
    assert.match(new TextDecoder().decode(entries.get('ppt/slides/slide1.xml')),/<asvg:svgBlip/);
    const require=createRequire(new URL('../../safe-bash-node-libraries/package.json',import.meta.url));
    const NativePptxGenJS=require('pptxgenjs'),native=new NativePptxGenJS();
    native.addSlide().addImage({data:'image/svg+xml;base64,'+Buffer.from(svg).toString('base64'),x:1,y:1,w:1,h:1});
    const nativeEntries=readZipArchiveEntries(await native.write({outputType:'nodebuffer'}));
    const fallback=[...entries].find(([name])=>name.startsWith('ppt/media/')&&name.endsWith('.png'));
    const nativeFallback=[...nativeEntries].find(([name])=>name.startsWith('ppt/media/')&&name.endsWith('.png'));
    assert.ok(fallback);assert.ok(nativeFallback);assert.deepEqual(fallback[1],nativeFallback[1]);
  } finally {await fs.destroy();}
});
