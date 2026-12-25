import { retainPptxGradient } from "./pptx-linear-gradient.js";
import { docxImageCrop } from "./docx-image-crop.js";
import { resolvePath } from "@poe-code/safe-fs/core";
import { formatPdfNumber } from "@poe-code/pdf-ast";
import { renderRetainedPptxChart } from "./retained-pptx-chart.js";
import { pptxTableCellBorders, pptxTableCellFill, pptxTableStyle } from "./pptx-table-style.js";
import { pptxTextStyles } from "./pptx-text-styles.js";
import { RetainedPdf } from "./retained-pdf-storage.js";
import { pdfaPart } from "./pdfa.js";
import { RetainedSlide, SlideRecords, renderRetainedSlide, pptxOutlinePatterns } from "./retained-slide.js";
import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import { createZipCodec } from "@poe-code/office-package/zip";
import { openRetainedXml, openRetainedXmlDocument, resolveOfficeResources } from "@poe-code/office-xml";
import { yieldTurn } from "safe-bash-contracts/yield";
import { OfficeXml, SpanMap, type OfficeElement } from "./retained-office-xml.js";
import { RetainedSpans } from "./retained-spans.js";
import { retainXmlText } from "./retained-xml-text.js";
import { retainDocumentProperty } from "./retained-document-property.js";
import { formatCounter } from "./retained-docx-numbering.js";
import { escapeHtmlText } from "./html.js";
import { rtfDocxStyleMetadata } from "./rtf-styles.js";
import { docxHeadingStyles, docxDocumentPrefix, docxDocumentSuffix } from "./docx-parts.js";
import type { RetainedSofficeContext, SofficeSnapshot } from "./retained-input.js";

/** Slide ordering, paragraph spans and markup remain in the caller's backing. */
export async function retainPptxText(storage: PagedStorage, source: SofficeSnapshot, context: RetainedSofficeContext,
  output?: {readonly format: string; readonly title: string; readonly filterOptions?: string | undefined; readonly docxMetadata?: Record<string, string> | undefined}): Promise<SofficeSnapshot> {
  const {signal} = context, encoder = new TextEncoder(), records = new IntegerTable(storage), heap = new IntegerTable(storage), names = new SpanMap(storage,signal);
  const pdf = output?.format === "pdf" ? new RetainedPdf(storage, context, pdfaPart(output.filterOptions) !== undefined) : undefined, resources = new SpanMap(storage, signal);
  let filter: Record<string, unknown> = {};
  if (pdf && output?.filterOptions?.trim().startsWith('{')) {
    try { const parsed = JSON.parse(output.filterOptions); if (parsed && typeof parsed === 'object') filter = parsed; }
    catch { /* Invalid JSON FilterData uses the default export settings. */ }
  }
  const option = (key: string) => {
    const value = filter[key];
    return value && typeof value === 'object' && 'value' in value ? value.value : value;
  };
  const enabled = (key: string) => option(key) === true || option(key) === 'true';
  const exportHiddenSlides = enabled('ExportHiddenSlides'), exportNotes = enabled('ExportNotesPages');
  const onlyNotes = exportNotes && enabled('ExportOnlyNotesPages');
  let count = 0, declared = false;
  const literal = async (text: string) => {
    const position = storage.allocate(0); let size = 0;
    for (let at = 0; at < text.length;) {
      signal.throwIfAborted(); let end = Math.min(text.length, at + 4096);
      if (end < text.length && text.charCodeAt(end - 1) >= 0xd800 && text.charCodeAt(end - 1) <= 0xdbff) end--;
      const bytes = encoder.encode(text.slice(at,end)); await storage.append(bytes); size += bytes.length; at = end;
    }
    return {position,size};
  };
  async function* read(span: SofficeSnapshot) {
    for (let at = 0; at < span.size; at += 16384) { signal.throwIfAborted(); yield new Uint8Array(await storage.read(span.position+at,Math.min(16384,span.size-at))); }
  }
  const codec = createZipCodec(), limits = resolveOfficeResources({archiveLimits:{chunkSize:16384}}).archiveLimits;
  await codec.readZipArchive({size:source.size,read:(position,length)=>storage.read(source.position+position,Math.min(16384,length,source.size-position))},limits,signal,{storage,async onEntry(entry){
    const digits = entry.name.startsWith('ppt/slides/slide') && entry.name.endsWith('.xml') ? entry.name.slice(16,-4) : '';
    let selected = digits.length > 0; for (const char of digits) if (char < '0' || char > '9') { selected = false; break; }
    const position = storage.allocate(0); let size = 0;
    for await (const bytes of codec.decodeZipEntry(entry,limits,signal)) if (pdf || entry.name.endsWith(".xml") || entry.name.endsWith(".rels")) {await storage.append(bytes);size+=bytes.length;}
    await resources.set(await literal(entry.name), {position,size});
    if (!selected) return;
    const name = await literal(entry.name), previous = await names.get(name), row = previous?.position ?? count++;
    if (!previous) {await names.set(name,{position:row,size:0}); await heap.set(BigInt(row),BigInt(row));}
    for (const [field,value] of [name.position,name.size,position,size].entries()) await records.set(BigInt(row*4+field),BigInt(value));
  }});
  const resource = async (name: string) => resources.get(await literal(name));
  const open = async (source: SofficeSnapshot) => {
    if (declared) { const document = await openRetainedXmlDocument(read(source), {signal, workingStorage: {fs: context.fs, directory: context.cwd}}); await document.close(); }
    const xml = await openRetainedXml(read(source), {signal, workingStorage: {fs: context.fs, directory: context.cwd}}), index = new OfficeXml(xml, storage, signal);
    try {await index.retain(); return index;} catch (error) {await xml.close().catch(()=>{}); throw error;}
  };
  const numeric = async (index: OfficeXml, range: {start:number;length:number}, signed = false): Promise<number | undefined> => {
    let value=0,offset=0,negative=false;
    for await(const bytes of index.xml.read(range))for(const byte of bytes){if(signed&&offset===0&&byte===45)negative=true;else if(byte<48||byte>57)return undefined;else value=value*10+byte-48;offset++;}
    return offset>(negative?1:0)?negative?-value:value:undefined;
  };
  const pair = async (index: OfficeXml, first: number, end: number, tag: string, a: string, b: string, signed = false) => {
    for await(const element of index.elements(first,end,[tag],true,true)){
      const left=await index.attribute(element,a),right=await index.attribute(element,b);if(!left||!right)continue;
      const x=await numeric(index,left,signed),y=await numeric(index,right,signed);if(x!==undefined&&y!==undefined)return [x,y] as const;
    }
    return undefined;
  };
  let slideCx=12192000,slideCy=6858000,notesCx=6858000,notesCy=9144000;
  const retainValue = async (bytes: AsyncIterable<Uint8Array>) => {
    const position=storage.allocate(0);let size=0;
    for await(const chunk of bytes){await storage.append(chunk);size+=chunk.length;}
    return {position,size};
  };
  const attributeSpan = async (index: OfficeXml, element: OfficeElement, name: string) => {
    const range = await index.attribute(element, name);
    return range ? retainValue(index.xml.value(range, true)) : undefined;
  };
  const attributeText = async (index: OfficeXml, element: OfficeElement, name: string) => {
    const range = await index.attribute(element, name); if (!range) return undefined;
    let text = ''; const decoder = new TextDecoder();
    for await (const bytes of index.xml.value(range,true)) text += decoder.decode(bytes, {stream:true});
    return text + decoder.decode();
  };
  const showMasterShapes = async (index: OfficeXml) => {
    for await (const root of index.elements(0,index.count,['sld','sldLayout'],true,true)) {
      const value = await attributeText(index,root,'showMasterSp');
      return value !== '0' && value !== 'false';
    }
    return true;
  };
  const inheritedPart = async (path: string, type: 'slideLayout' | 'slideMaster' | 'theme' | 'themeOverride' | 'notesSlide' | 'notesMaster' | 'tableStyles') => {
    const slash = path.lastIndexOf('/'), rels = await resource(path.slice(0,slash+1)+'_rels/'+path.slice(slash+1)+'.rels');
    if (!rels) return undefined;
    const owner = await open(rels);
    try {
      for await (const rel of owner.elements(0,owner.count,['Relationship'],true,true)) {
        const kind = await attributeText(owner,rel,'Type');
        if (kind !== 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/'+type
          && kind !== 'http://purl.oclc.org/ooxml/officeDocument/relationships/'+type) continue;
        if (await attributeText(owner,rel,'TargetMode') === 'External') continue;
        const target = await attributeText(owner,rel,'Target');
        if (!target) throw new Error('Missing referenced PPTX '+type);
        const name = resolvePath('/'+path.slice(0,slash),target).slice(1), source = await resource(name);
        if (!source) throw new Error('Missing referenced PPTX '+type);
        return {name,source};
      }
    } finally { await owner.xml.close(); }
    return undefined;
  };
  let documentTitle: SofficeSnapshot | undefined;
  const packageRelationships = pdf ? await resource('_rels/.rels') : undefined;
  if (packageRelationships) {
    const owner = await open(packageRelationships);
    try {
      for await (const rel of owner.elements(0,owner.count,['Relationship'],true,true)) {
        if (await attributeText(owner,rel,'Type') !== 'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties'
          || await attributeText(owner,rel,'TargetMode') === 'External') continue;
        const target = await attributeText(owner,rel,'Target');
        const core = target ? await resource(resolvePath('/',target).slice(1)) : undefined;
        if (core) documentTitle = await retainDocumentProperty(storage,core,context,'title');
        break;
      }
    } finally { await owner.xml.close(); }
  }
  // Undefined inherits; an explicit background (including noFill) stops inheritance.
  const background = async (index: OfficeXml): Promise<string | null | undefined> => {
    for await (const common of index.elements(0,index.count,['cSld'])) {
      for await (const bg of index.elements(common.open+1,common.end,['bg'],true)) {
        for await (const properties of index.elements(bg.open+1,bg.end,['bgPr'])) {
          for await (const fill of index.elements(properties.open+1,properties.end,['solidFill'])) {
            for await (const color of index.elements(fill.open+1,fill.end,['srgbClr'],true)) {
              const range = await index.attribute(color,'val');
              if (!range || range.length > 64) throw new Error('Invalid PPTX background color');
              const rgb = await attributeText(index,color,'val');
              if (rgb?.length !== 6 || !Array.from(rgb).every(char => '0123456789abcdefABCDEF'.includes(char)))
                throw new Error('Invalid PPTX background color');
              let opacity = 1;
              for await (const alpha of index.elements(color.open+1,color.end,['alpha'],true)) {
                const value = await index.attribute(alpha,'val'), amount = value ? await numeric(index,value) : undefined;
                if (amount === undefined || amount < 0 || amount > 100000) throw new Error('Invalid PPTX background alpha');
                opacity = amount/100000;
              }
              if (!opacity) return null;
              // The page backdrop is white; blend only the background, never its content.
              return [0,2,4].map(offset => formatPdfNumber(1-opacity+opacity*parseInt(rgb.slice(offset,offset+2),16)/255)).join(' ');
            }
          }
        }
        return null;
      }
    }
    return undefined;
  };
  const visibleShape = async (index: OfficeXml, shape: OfficeElement, inherited: boolean) => {
    for await (const property of index.elements(shape.open+1,shape.end,['cNvPr','ph'],true,true)) {
      if (await index.name(property.name) === 'ph') { if (inherited) return false; }
      else {
        const hidden = await attributeText(index,property,'hidden');
        if (hidden === '1' || hidden === 'true') return false;
      }
    }
    return true;
  };
  const rotation = async (index: OfficeXml, transform: OfficeElement, kind: string) => {
    const range=await index.attribute(transform,'rot');let angle=0;
    if(range){
      let value='';
      for await(const bytes of index.xml.value(range,true)){
        if(value.length+bytes.length>64)throw new Error(`Invalid PPTX ${kind} rotation`);
        value+=new TextDecoder().decode(bytes);
      }
      value=value.trim();const digits=value.startsWith('-')||value.startsWith('+')?value.slice(1):value;
      if(!digits||[...digits].some(char=>char<'0'||char>'9'))throw new Error(`Invalid PPTX ${kind} rotation`);
      angle=Number(value);
      if(!Number.isInteger(angle)||angle < -2147483648||angle > 2147483647)throw new Error(`Invalid PPTX ${kind} rotation`);
    }
    return (angle%21600000)/60000;
  };
  async function* shapes(index: OfficeXml): AsyncGenerator<OfficeElement & {groupX: number; groupY: number; groupScaleX: number; groupScaleY: number; groupAngle: number}> {
    // Keep ancestry in bounded caller-owned storage, not a JS recursion stack.
    const groups = new SlideRecords(storage,7);
    let parent = -1, end = index.count, groupX = 0, groupY = 0, groupScaleX = 1, groupScaleY = 1, groupAngle = 0;
    for (let cursor=0;cursor<index.count;cursor++) {
      if (cursor === end && parent >= 0) {
        [parent,end,groupX,groupY,groupScaleX,groupScaleY,groupAngle] = await groups.get(parent) as [number,number,number,number,number,number,number];
      }
      const token = await index.token(cursor);
      if (token.kind !== 'start-name') continue;
      const name = await index.name(token.range);
      if (name === 'grpSp') {
        for await (const group of index.elements(cursor,end,['grpSp'],true)) {
          if (group.open === group.end) { cursor=group.end; break; }
          let hidden = false;
          for await (const properties of index.elements(group.open+1,group.end,['nvGrpSpPr'])) {
            hidden = !await visibleShape(index,properties,false); break;
          }
          if (hidden) { cursor=group.end; break; }
          await groups.add([parent,end,groupX,groupY,groupScaleX,groupScaleY,groupAngle]);
          parent=groups.count-1; end=group.end;
          for await (const properties of index.elements(group.open+1,group.end,['grpSpPr'])) {
            for await (const transform of index.elements(properties.open+1,properties.end,['xfrm'])) {
              const off=await pair(index,transform.open+1,transform.end,'off','x','y',true);
              const childOff=await pair(index,transform.open+1,transform.end,'chOff','x','y',true);
              const extent=await pair(index,transform.open+1,transform.end,'ext','cx','cy');
              const childExtent=await pair(index,transform.open+1,transform.end,'chExt','cx','cy');
              // Missing/zero child extents retain unit scale on that axis.
              let scaleX=extent && childExtent?.[0] ? extent[0]/childExtent[0] : 1;
              const scaleY=extent && childExtent?.[1] ? extent[1]/childExtent[1] : 1;
              const flipRange=await index.attribute(transform,'flipH');
              if(flipRange&&flipRange.length>64)throw new Error('Invalid PPTX group reflection');
              const flip=(await attributeText(index,transform,'flipH'))?.trim();
              if(flip!==undefined&&!['1','0','true','false'].includes(flip))throw new Error('Invalid PPTX group reflection');
              const reflected=flip==='1'||flip==='true';
              // A signed scale composes nested reflections in the same bounded stack.
              if(reflected)scaleX=-scaleX;
              const angle=await rotation(index,transform,'group');
              const parentCos=Math.cos(groupAngle*Math.PI/180),parentSin=Math.sin(groupAngle*Math.PI/180);
              // Scale the group frame, then rotate its center in the parent frame.
              const centerX=groupScaleX*((off?.[0]??0)+(extent?.[0]??0)/2);
              const centerY=groupScaleY*((off?.[1]??0)+(extent?.[1]??0)/2);
              const childCenterX=groupScaleX*(scaleX*(childOff?.[0]??0)+(reflected?-1:1)*(extent?.[0]??0)/2);
              const childCenterY=groupScaleY*(scaleY*(childOff?.[1]??0)+(extent?.[1]??0)/2);
              groupAngle=(groupAngle+(groupScaleX<0?-angle:angle))%360;
              const cos=Math.cos(groupAngle*Math.PI/180),sin=Math.sin(groupAngle*Math.PI/180);
              groupX+=parentCos*centerX-parentSin*centerY-cos*childCenterX+sin*childCenterY;
              groupY+=parentSin*centerX+parentCos*centerY-sin*childCenterX-cos*childCenterY;
              groupScaleX*=scaleX; groupScaleY*=scaleY;
              if (![groupX,groupY,groupScaleX,groupScaleY].every(Number.isFinite)) throw new Error('Invalid PPTX group transform');
              break;
            }
            break;
          }
          cursor=group.open;
          break;
        }
      } else if (name === 'sp') {
        for await (const shape of index.elements(cursor,end,['sp'])) {
          yield {...shape,groupX,groupY,groupScaleX,groupScaleY,groupAngle}; cursor=shape.end; break;
        }
      }
    }
  }
  const manifest = await resource('ppt/presentation.xml');
  if (manifest) {
    const index = await open(manifest);
    let hasSlideList = false;
    try {
      const size = await pair(index,0,index.count,'sldSz','cx','cy');
      if (size) { slideCx=size[0]; slideCy=size[1]; }
      if (!Number.isFinite(slideCx) || !Number.isFinite(slideCy) || slideCx <= 0 || slideCy <= 0) throw new Error('Invalid PPTX slide size');
      if (exportNotes) {
        const notesSize = await pair(index,0,index.count,'notesSz','cx','cy');
        if (notesSize) [notesCx,notesCy] = notesSize;
        if (![notesCx,notesCy].every(value => Number.isFinite(value) && value > 0)) throw new Error('Invalid PPTX notes size');
      }
      for await (const ignored of index.elements(0,index.count,['sldIdLst'],true,true)) { hasSlideList = true; break; }
    } finally { await index.xml.close(); }
    if (hasSlideList) {
      const document = await openRetainedXmlDocument(read(manifest), {signal, workingStorage: {fs: context.fs, directory: context.cwd}});
      const small = async (source: AsyncIterable<Uint8Array>) => {
        let text = '';
        for await (const bytes of source) {
          if (text.length + bytes.length > 128) return '';
          text += new TextDecoder().decode(bytes);
        }
        return text;
      };
      try {
        const namespace = await small(document.namespace(document.root));
        if (await small(document.raw(document.root.localName)) === 'presentation') for await (const list of document.children(document.root)) {
          if (list.kind !== 'element' || await small(document.raw(list.localName)) !== 'sldIdLst' || await small(document.namespace(list)) !== namespace) continue;
          declared = true; let nextRow = count; count = 0;
          const targets = new SpanMap(storage, signal), rels = await resource('ppt/_rels/presentation.xml.rels');
          if (rels) {
            const owner = await open(rels);
            try {
              for await (const rel of owner.elements(0,owner.count,['Relationship'],true,true)) {
                const id = await attributeSpan(owner,rel,'Id'), target = await attributeText(owner,rel,'Target');
                if (id && target && await attributeText(owner,rel,'TargetMode') !== 'External') await targets.set(id, await literal(resolvePath('/ppt',target).slice(1)));
              }
            } finally { await owner.xml.close(); }
          }
          for await (const slide of document.children(list)) {
            if (slide.kind !== 'element' || await small(document.raw(slide.localName)) !== 'sldId' || await small(document.namespace(slide)) !== namespace) continue;
            let id: SofficeSnapshot | undefined;
            for await (const attribute of document.attributes(slide)) {
              if (await small(document.raw(attribute.localName)) === 'id' && await small(document.namespace(attribute)))
                id = await retainValue(document.text(attribute));
            }
            const target = id ? await targets.get(id) : undefined, source = target ? await resources.get(target) : undefined;
            if (!target || !source) throw new Error('Missing referenced PPTX slide');
            const row = nextRow++;
            for (const [field,value] of [target.position,target.size,source.position,source.size].entries()) await records.set(BigInt(row*4+field),BigInt(value));
            await heap.set(BigInt(count++),BigInt(row));
          }
          break;
        }
      } finally { await document.close(); }
    }
  }
  const span = async (row: number, field: number): Promise<SofficeSnapshot> => ({position:Number(await records.get(BigInt(row*4+field))),size:Number(await records.get(BigInt(row*4+field+1)))});
  const key = async (row: number) => { let result=''; const decoder=new TextDecoder(); for await(const bytes of read(await span(row,0))) result+=decoder.decode(bytes,{stream:true}); return result+decoder.decode(); };
  const less = async (a: number,b: number) => { const order=(await key(a)).localeCompare(await key(b),undefined,{numeric:true}); return order<0 || order===0 && a<b; };
  const at = async (index: number) => Number(await heap.get(BigInt(index)));
  const sift = async (start: number,length: number) => {
    const value=await at(start); let parent=start;
    while(parent*2+1<length){let child=parent*2+1;if(child+1<length&&await less(await at(child+1),await at(child)))child++;
      if(!await less(await at(child),value))break;await heap.set(BigInt(parent),BigInt(await at(child)));parent=child;await yieldTurn(signal);}
    await heap.set(BigInt(parent),BigInt(value));
  };
  for(let index=declared?-1:Math.floor(count/2)-1;index>=0;index--)await sift(index,count);
  const result=new RetainedSpans(storage,signal), newline=await literal('\n'), slideGap=await literal('\n\n'), tab=await literal('\t');
  const markup=output?.format==='html'||output?.format==='docx', html=output?.format==='html';
  if(markup)await result.add(await literal(html?`<!DOCTYPE html>\n<html><head><meta charset="utf-8"><title>${escapeHtmlText(output!.title)}</title></head><body>\n`:docxDocumentPrefix));
  const add=async(value:SofficeSnapshot,heading:boolean)=>{
    if(pdf)return;
    if(!markup){await result.add(value);return;}
    if (heading && output?.docxMetadata && !output.docxMetadata["word/styles.xml"]) {
      rtfDocxStyleMetadata(output.docxMetadata);
      output.docxMetadata["word/styles.xml"] = docxHeadingStyles;
    }
    await result.add(await literal(html?heading?'<h1>':'<p>':'<w:p>'+(heading?'<w:pPr><w:pStyle w:val="Heading1"/></w:pPr>':'')+'<w:r><w:t>'));
    const parts=new RetainedSpans(storage,signal),decoder=new TextDecoder('utf-8',{ignoreBOM:true});
    const escaped=(text:string)=>html?escapeHtmlText(text):text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
    for await(const bytes of read(value))await parts.add(await literal(escaped(decoder.decode(bytes,{stream:true}))));
    await parts.add(await literal(escaped(decoder.decode())));await result.add(await parts.finish());
    await result.add(await literal(html?heading?'</h1>\n':'</p>\n':'</w:t></w:r></w:p>'));
  };
  // Retain the sorted order because notes export visits the same slides again.
  const ordered = new IntegerTable(storage);
  for (let slide=0;slide<count;slide++) {
    signal.throwIfAborted();
    const row=await at(declared?slide:0),remaining=count-slide-1;
    await ordered.set(BigInt(slide),BigInt(row));
    if(!declared&&remaining){await heap.set(0n,BigInt(await at(remaining)));await sift(0,remaining);}
  }
  for (const notesPage of onlyNotes ? [true] : exportNotes ? [false,true] : [false]) for(let slide=0;slide<count;slide++){
    signal.throwIfAborted();const row=Number(await ordered.get(BigInt(slide)));
    const index=await open(await span(row,2)),xml=index.xml;let failed=true;
    const styleParts: OfficeXml[] = [];
    try{
      if (pdf && !exportHiddenSlides) {
        let hidden = false;
        for await (const root of index.elements(0,index.count,['sld'],true,true)) {
          const show = await attributeText(index,root,'show');
          hidden = show === '0' || show === 'false';
          break;
        }
        if (hidden) { failed=false; continue; }
      }
      let paragraphs=0; const presentation=pdf?new RetainedSlide(storage,signal):undefined;
      let notesIndex: OfficeXml | undefined, notesMaster: OfficeXml | undefined;
      const placeholder = async (owner: OfficeXml, shape: OfficeElement) => {
        for await (const ph of owner.elements(shape.open+1,shape.end,['ph'],true,true)) return await attributeText(owner,ph,'type') ?? 'obj';
        return undefined;
      };
      const notesPlacement = async (owner: OfficeXml, shape: OfficeElement, type: string | undefined) => {
        let off = await pair(owner,shape.open+1,shape.end,'off','x','y',true);
        let extent = await pair(owner,shape.open+1,shape.end,'ext','cx','cy');
        if ((!off || !extent) && notesMaster && type) {
          for await (const inherited of shapes(notesMaster)) {
            if (await placeholder(notesMaster,inherited) !== type) continue;
            off ??= await pair(notesMaster,inherited.open+1,inherited.end,'off','x','y',true);
            extent ??= await pair(notesMaster,inherited.open+1,inherited.end,'ext','cx','cy');
            break;
          }
        }
        off ??= type === 'sldImg' ? [notesCx/6,notesCy*0.075] : [notesCx/10,notesCy*0.475];
        extent ??= type === 'sldImg' ? [notesCx*2/3,notesCx*2/3*slideCy/slideCx] : [notesCx*0.8,notesCy*0.45];
        if (![...off,...extent].every(Number.isFinite) || extent[0] <= 0 || extent[1] <= 0) throw new Error('Invalid PPTX notes placement');
        return {x:off[0]/12700,y:(notesCy-off[1]-extent[1])/12700,width:extent[0]/12700,height:extent[1]/12700};
      };
      let thumbnail = {x:notesCx/12700/6,y:(notesCy*0.925-notesCx*2/3*slideCy/slideCx)/12700,width:notesCx/12700*2/3,height:notesCx/12700*2/3*slideCy/slideCx};
      if (pdf && notesPage) {
        const notes = await inheritedPart(await key(row),'notesSlide');
        if (notes) {
          notesIndex = await open(notes.source); styleParts.push(notesIndex);
          const master = await inheritedPart(notes.name,'notesMaster');
          if (master) { notesMaster = await open(master.source); styleParts.push(notesMaster); }
        }
        if (notesIndex) for await (const shape of shapes(notesIndex)) {
          if (await placeholder(notesIndex,shape) === 'sldImg') { thumbnail = await notesPlacement(notesIndex,shape,'sldImg'); break; }
        }
        const {x,y,width,height} = thumbnail;
        await pdf.append(`q\n${[x,y,width,height].map(formatPdfNumber).join(' ')} re W n\n${[width/(slideCx/12700),0,0,height/(slideCy/12700),x,y].map(formatPdfNumber).join(' ')} cm\n`);
      }
      if (pdf) {
        for await (const common of index.elements(0,index.count,['cSld'])) {
          const name = await index.attribute(common,'name');
          if (name?.length && (!notesPage || onlyNotes)) await pdf.outline(1,index.xml.value(name,true),(notesPage ? notesCy : slideCy)/12700);
          break;
        }
        let fill = await background(index), path = await key(row);
        for (const type of ['slideLayout','slideMaster'] as const) {
          if (fill !== undefined) break;
          const part = await inheritedPart(path,type); if (!part) break;
          const parent = await open(part.source);
          try { fill = await background(parent); }
          finally { await parent.xml.close(); }
          path = part.name;
        }
        if (fill) await pdf.append(`q\n${fill} rg\n0 0 ${formatPdfNumber(slideCx/12700)} ${formatPdfNumber(slideCy/12700)} re f\nQ\n`);
      }
      if(slide&&!markup&&!pdf)await result.add(slideGap);
      let textStyles: Awaited<ReturnType<typeof pptxTextStyles>> | undefined;
      let themeEffects: {index: OfficeXml; list: OfficeElement} | undefined;
      let themeLines: {index: OfficeXml; list: OfficeElement} | undefined;
      if (presentation) {
        const layoutPart = await inheritedPart(await key(row), 'slideLayout');
        const masterPart = layoutPart ? await inheritedPart(layoutPart.name, 'slideMaster') : undefined;
        const themePart = (masterPart ? await inheritedPart(masterPart.name, 'theme') : undefined)
          ?? await inheritedPart('ppt/presentation.xml', 'theme');
        const indexes: (OfficeXml | undefined)[] = [];
        for (const source of [layoutPart?.source, masterPart?.source, manifest, themePart?.source]) {
          const part = source ? await open(source) : undefined;
          if (part) styleParts.push(part);
          indexes.push(part);
        }
        textStyles = await pptxTextStyles(index, indexes[0], indexes[1], indexes[2], indexes[3]);
        const theme = indexes[3];
        if (theme) for await (const scheme of theme.elements(0,theme.count,['fmtScheme'])) {
          for await (const list of theme.elements(scheme.open+1,scheme.end,['lnStyleLst'])) {
            themeLines = {index:theme,list};
            break;
          }
          for await (const list of theme.elements(scheme.open+1,scheme.end,['effectStyleLst'])) {
            themeEffects = {index:theme,list};
            break;
          }
          break;
        }
      }
      const hyperlinks = new SpanMap(storage, signal), slideLinks = new SpanMap(storage, signal), slideIndex = index;
      if (pdf) {
        const path = await key(row), slash = path.lastIndexOf('/');
        if (!notesPage || onlyNotes) await pdf.bookmark(await literal(path), 0, (notesPage ? notesCy : slideCy)/12700);
        const rels = await resource(path.slice(0,slash+1)+'_rels/'+path.slice(slash+1)+'.rels');
        if (rels) {
          const owner = await open(rels);
          try {
            for await (const rel of owner.elements(0,owner.count,['Relationship'],true,true)) {
              const type = await owner.attribute(rel,'Type'), mode = await owner.attribute(rel,'TargetMode');
              if (!type || type.length > 128 || mode && mode.length > 16) continue;
              const kind = await attributeText(owner,rel,'Type');
              if ((kind === 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide'
                || kind === 'http://purl.oclc.org/ooxml/officeDocument/relationships/slide')
                && await attributeText(owner,rel,'TargetMode') !== 'External') {
                const id = await attributeSpan(owner,rel,'Id'), target = await attributeText(owner,rel,'Target');
                if (id?.size && target) await slideLinks.set(id,await literal('#'+resolvePath('/'+path.slice(0,slash),target).slice(1)));
                continue;
              }
              if (kind !== 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink'
                && kind !== 'http://purl.oclc.org/ooxml/officeDocument/relationships/hyperlink') continue;
              if (await attributeText(owner,rel,'TargetMode') !== 'External') continue;
              const id = await attributeSpan(owner,rel,'Id'), uri = await attributeSpan(owner,rel,'Target');
              if (id?.size && uri?.size) await hyperlinks.set(id,uri);
            }
          } finally { await owner.xml.close(); }
        }
      }
      const text=async(index:OfficeXml,element:OfficeElement,shape?:OfficeElement,target=presentation,tableBold?:number)=>{
        const xml=index.xml;
        const runs=new RetainedSpans(storage,signal), colors=new SlideRecords(storage,3), styles=new SlideRecords(storage,11);
        const pointSize=async(properties:OfficeElement)=>{
          const range=await index.attribute(properties,'sz'),size=range?await numeric(index,range):undefined;
          return size!==undefined&&size>0&&Number.isFinite(size)?size/100:undefined;
        };
        const baseline=async(properties:OfficeElement)=>{
          const range=await index.attribute(properties,'baseline');
          if(!range)return undefined;
          const value=await numeric(index,range,true);
          if(value===undefined||!Number.isFinite(value))throw new Error('Invalid PPTX text baseline');
          return value;
        };
        const emphasis=async(properties:OfficeElement,name:string)=>{
          const range=await index.attribute(properties,name);
          if(range&&range.length>16)throw new Error('Invalid PPTX text emphasis');
          const value=await attributeText(index,properties,name);
          return value===undefined?undefined:Number(value==='1'||value==='true');
        };
        const singleUnderline=async(properties:OfficeElement)=>{
          const range=await index.attribute(properties,'u');
          if(!range)return undefined;
          if(range.length>64)throw new Error('Invalid PPTX text underline');
          return Number(await attributeText(index,properties,'u')==='sng');
        };
        const singleStrike=async(properties:OfficeElement)=>{
          const range=await index.attribute(properties,'strike');
          if(!range)return undefined;
          if(range.length>64)throw new Error('Invalid PPTX text strikethrough');
          return Number(await attributeText(index,properties,'strike')==='sngStrike');
        };
        let offset=0;
        async function* paragraphs() {
          if(tableBold!==undefined){
            let found=false;
            for await(const paragraph of index.elements(element.open+1,element.end,['p'])){found=true;yield paragraph;}
            if(found)return;
          }
          yield element;
        }
        for await(const paragraph of paragraphs()){
          const defaultColor=await textStyles?.defaultProperty('color',index,paragraph,shape??element);
          const defaultFont=await textStyles?.defaultProperty('font',index,paragraph,shape??element)??0;
          let defaultSize=0, defaultBold=-1, defaultItalic=0, defaultUnderline=0, defaultStrike=0, defaultBaseline=0;
          if(tableBold!==undefined){
            defaultBold=tableBold;
            let level=0;
            for await(const properties of index.elements(paragraph.open+1,paragraph.end,['pPr'],true)){
              level=Number(await attributeText(index,properties,'lvl')??0);break;
            }
            if(!Number.isInteger(level)||level<0||level>8)throw new Error('Invalid PPTX list level');
            const owner=shape??element;
            for await(const list of index.elements(owner.open+1,owner.end,['lstStyle'])){
              for(const name of ['defPPr',`lvl${level+1}pPr`])
                for await(const properties of index.elements(list.open+1,list.end,[name]))
                  for await(const defaults of index.elements(properties.open+1,properties.end,['defRPr'],true))
                    defaultBold=await emphasis(defaults,'b')??defaultBold;
              break;
            }
          }
          if(target)for await(const properties of index.elements(paragraph.open+1,paragraph.end,['pPr']))
            for await(const defaults of index.elements(properties.open+1,properties.end,['defRPr'],true)){
              defaultSize=await pointSize(defaults)??0;defaultBaseline=await baseline(defaults)??0;
              defaultBold=await emphasis(defaults,'b')??defaultBold;defaultItalic=await emphasis(defaults,'i')??0;
              defaultUnderline=await singleUnderline(defaults)??0;
              defaultStrike=await singleStrike(defaults)??0;
            }
          for await(const run of index.elements(paragraph.open+1,paragraph.end,['r','fld','br','t'],true)) {
            let paint=defaultColor,size=defaultSize,family=defaultFont,bold=defaultBold,italic=defaultItalic,underline=defaultUnderline,strike=defaultStrike,rise=defaultBaseline;
            let uri: SofficeSnapshot | undefined;
            if(target)for await(const properties of index.elements(run.open+1,run.end,['rPr'],true)){
              rise=await baseline(properties)??defaultBaseline;
              paint=await textStyles?.color(index,properties)??defaultColor;size=await pointSize(properties)??defaultSize;
              family=await textStyles?.font(index,properties)??defaultFont;bold=await emphasis(properties,'b')??defaultBold;italic=await emphasis(properties,'i')??defaultItalic;
              underline=await singleUnderline(properties)??defaultUnderline;
              strike=await singleStrike(properties)??defaultStrike;
              if (index === slideIndex) for await (const link of index.elements(properties.open+1,properties.end,['hlinkClick'],true)) {
                // Actions and internal jumps are not external text URI links.
                if (await index.attribute(link,'action')) continue;
                const id = await attributeSpan(index,link,'id');
                if (id) uri = await hyperlinks.get(id);
              }
            }
            const append=async (value:SofficeSnapshot)=>{
              await runs.add(value);
              if(target&&value.size){
                if(paint!==undefined)await colors.add([offset,value.size,paint]);
                await styles.add([offset,value.size,size,family,bold,italic,underline,strike,rise,uri?.position??0,uri?.size??0]);
              }
              offset+=value.size;
            };
            const name=await index.name(run.name);
            if(name==='br'){if(target)await append(newline);}
            else if(name==='t')await append(await retainXmlText(storage,xml.read(run.body),signal,false));
            else for await(const part of index.elements(run.open+1,run.end,['t']))await append(await retainXmlText(storage,xml.read(part.body),signal,false));
          }
        }
        const joined=await runs.finish(),decoder=new TextDecoder('utf-8',{ignoreBOM:true});let first=-1,last=0;offset=0;
        const inspect=(text:string)=>{for(const char of text){const size=encoder.encode(char).length;if(char.trim()){if(first<0)first=offset;last=offset+size;}offset+=size;}};
        for await(const bytes of read(joined))inspect(decoder.decode(bytes,{stream:true}));inspect(decoder.decode());
        if(target)for(let row=0;row<colors.count;row++){
          const [start,size,paint]=await colors.get(row);
          await target.colors.add([joined.position+start!,size!,paint!]);
        }
        if(target)for(let row=0;row<styles.count;row++){
          const [start,length,size,family,bold,italic,underline,strike,rise,uriPosition,uriSize]=await styles.get(row);
          await target.runs.add([joined.position+start!,length!,size!,family!,bold!,italic!,underline!,strike!,rise!,uriPosition!,uriSize!]);
        }
        return {position:joined.position+Math.max(0,first),size:first<0?0:last-first};
      };
      const lineSpacing=async(index:OfficeXml,paragraph:OfficeElement)=>{
        for await(const properties of index.elements(paragraph.open+1,paragraph.end,['pPr'],true))
          for await(const spacing of index.elements(properties.open+1,properties.end,['lnSpc'],true))
            for await(const points of index.elements(spacing.open+1,spacing.end,['spcPts'],true)){
              const range=await index.attribute(points,'val'),value=range?await numeric(index,range):undefined;
              if(value===undefined||!Number.isInteger(value)||value<0||value>20116800)throw new Error('Invalid PPTX line spacing');
              return value/100;
            }
        return -1;
      };
      const paragraph=async(value:SofficeSnapshot, firstRun=0, runCount=0, alignment=0, spacing=-1)=>{
        if(presentation)await presentation.paragraphs.add([value.position,value.size,firstRun,runCount,alignment,spacing]);
        if(paragraphs&&!markup&&!pdf)await result.add(newline);await add(value,paragraphs===0);paragraphs++;
      };
      if (presentation && await showMasterShapes(index)) {
        const inherit = async (path: string, type: 'slideLayout' | 'slideMaster'): Promise<void> => {
          const part = await inheritedPart(path,type); if (!part) return;
          const parent = await open(part.source);
          try {
            if (type === 'slideLayout' && await showMasterShapes(parent)) await inherit(part.name,'slideMaster');
            for await (const shape of shapes(parent)) {
              // Layout/master placeholders carry editing prompts, not slide content.
              if (!await visibleShape(parent,shape,true)) continue;
              const off = await pair(parent,shape.open+1,shape.end,'off','x','y',true), extent = await pair(parent,shape.open+1,shape.end,'ext','cx','cy');
              if (!off || !extent) continue;
              let top = (slideCy-off[1]*shape.groupScaleY-shape.groupY)/12700;
              for await (const para of parent.elements(shape.open+1,shape.end,['p'])) {
                const value = await text(parent,para,shape); if (!value.size) continue;
                let size = 18;
                for await (const properties of parent.elements(para.open+1,para.end,['rPr','defRPr'],true,true)) {
                  const range = await parent.attribute(properties,'sz'), points = range ? await numeric(parent,range) : undefined;
                  if (points !== undefined && points > 0) { size = points/100; break; }
                }
                top -= size;
                const width=extent[0]*shape.groupScaleX;
                await presentation.background.add([value.position,value.size,(off[0]*shape.groupScaleX+shape.groupX+Math.min(0,width))/12700,top,Math.abs(width)/12700,size]);
                top -= size*0.35;
              }
            }
          } finally { await parent.xml.close(); }
        };
        await inherit(await key(row),'slideLayout');
      }
      const slideShapes: AsyncIterable<OfficeElement & {groupX?: number; groupY?: number; groupScaleX?: number; groupScaleY?: number; groupAngle?: number}> = presentation ? shapes(index) : index.elements(0,index.count,['sp']);
      for await(const shape of slideShapes){
        if (presentation && !await visibleShape(index,shape,false)) continue;
        const first=paragraphs;
        // DrawingML has nine list levels; counters are local to this text body.
        const counters: {type: string; value: number}[] = [];
        const listStyles: (OfficeElement | undefined)[] = [];
        if(presentation)for await(const style of index.elements(shape.open+1,shape.end,['lstStyle'])){
          for(let level=0;level<9;level++)for await(const properties of index.elements(style.open+1,style.end,[`lvl${level+1}pPr`]))listStyles[level]=properties;
        }
        for await(const para of index.elements(shape.open+1,shape.end,['p'])){
          let firstRun=presentation?.runs.count ?? 0;
          let value=await text(index,para,shape);
          if(presentation&&value.size){
            let level=0,properties:OfficeElement|undefined,bullet:OfficeElement|undefined;
            for await(const candidate of index.elements(para.open+1,para.end,['pPr'],true)){
              properties=candidate;
              const range=await index.attribute(candidate,'lvl');
              level=range?(await numeric(index,range)??0):0;
              break;
            }
            if(!Number.isInteger(level)||level<0||level>8)throw new Error('Invalid PPTX list level');
            for(const source of [properties,listStyles[level]]){
              if(!source)continue;
              for await(const candidate of index.elements(source.open+1,source.end,['buNone','buChar','buAutoNum'],true)){bullet=candidate;break;}
              if(bullet)break;
            }
            let marker='';
            const kind=bullet?await index.name(bullet.name):'';
            if(bullet&&kind==='buChar'){
              const range=await index.attribute(bullet,'char');
              if(range&&range.length>64)throw new Error('Invalid PPTX bullet character');
              marker=await attributeText(index,bullet,'char')??'';
            }else if(bullet&&kind==='buAutoNum'){
              const typeRange=await index.attribute(bullet,'type');
              if(typeRange&&typeRange.length>64)throw new Error('Invalid PPTX numbering type');
              const type=await attributeText(index,bullet,'type')??'arabicPeriod';
              const startRange=await index.attribute(bullet,'startAt'),start=startRange?await numeric(index,startRange):undefined;
              if(startRange&&(start===undefined||!Number.isInteger(start)||start<1||start>32767))throw new Error('Invalid PPTX numbering start');
              const previous=counters[level],number=start??(previous?.type===type?previous.value+1:1);
              counters[level]={type,value:number};counters.length=level+1;
              const format=type.startsWith('alphaLc')?'lowerLetter':type.startsWith('alphaUc')?'upperLetter':type.startsWith('romanLc')?'lowerRoman':type.startsWith('romanUc')?'upperRoman':'decimal';
              marker=formatCounter(number,format);
              if(type.endsWith('ParenBoth'))marker=`(${marker})`;
              else if(type.endsWith('ParenR'))marker+=')';
              else if(!type.endsWith('Plain'))marker+='.';
            }else counters.length=level;
            if(marker){
              const marked=new RetainedSpans(storage,signal);
              const prefix=await literal(marker+' '),end=presentation.runs.count,original=firstRun;
              firstRun=end;
              await presentation.runs.add([prefix.position,prefix.size,0,0,-1,0,0,0,0,0,0]);
              for(let run=original;run<end;run++)await presentation.runs.add(await presentation.runs.get(run));
              await marked.add(prefix);await marked.add(value);value=await marked.finish();
            }
          }
          if(value.size)await paragraph(value,firstRun,(presentation?.runs.count ?? 0)-firstRun,await textStyles?.defaultProperty('alignment',index,para,shape)??0,presentation?await lineSpacing(index,para):-1);
        }
        if(presentation){
          let fill = -1, opacity = 1, geometryKind = 0, stroke = -1, strokeWidth = 0, strokePattern = 0, strokeOpacity = 1, strokeJoin = 1, miterLimit = 10;
          let gradient: Awaited<ReturnType<typeof retainPptxGradient>> | undefined;
          let themeEffect: OfficeElement | undefined, themeLine: OfficeElement | undefined;
          if (themeEffects || themeLines) for await (const style of index.elements(shape.open+1,shape.end,['style'])) {
            if (themeLines) for await (const reference of index.elements(style.open+1,style.end,['lnRef'],true)) {
              const range = await index.attribute(reference,'idx'), selected = range ? await numeric(index,range) : undefined;
              if (selected !== undefined && Number.isSafeInteger(selected) && selected > 0) {
                let slot = 0;
                for await (const line of themeLines.index.elements(themeLines.list.open+1,themeLines.list.end,['ln'],true)) {
                  if (++slot === selected) { themeLine = line; break; }
                }
              }
              break;
            }
            if (themeEffects) for await (const reference of index.elements(style.open+1,style.end,['effectRef'],true)) {
              const range = await index.attribute(reference,'idx'), selected = range ? await numeric(index,range) : undefined;
              if (selected !== undefined && Number.isSafeInteger(selected) && selected > 0) {
                let slot = 0;
                for await (const effect of themeEffects.index.elements(themeEffects.list.open+1,themeEffects.list.end,['effectStyle'],true)) {
                  if (++slot === selected) { themeEffect = effect; break; }
                }
              }
              break;
            }
            break;
          }
          let shadow: {color: number; opacity: number; blur: number; scaleX: number; scaleY: number; alignment: string; distance: number; direction: number; rotate: boolean} | undefined;
          for await (const properties of index.elements(shape.open+1,shape.end,['spPr'])) {
            let preset: string | undefined;
            for await (const geometry of index.elements(properties.open+1,properties.end,['prstGeom'],true,true))
              preset = await attributeText(index,geometry,'prst');
            if (preset !== 'rect' && preset !== 'ellipse' && preset !== 'triangle' && preset !== 'roundRect' && preset !== 'diamond' && preset !== 'star5') {
              for await (const paint of index.elements(properties.open+1,properties.end,['gradFill','ln','effectLst','effectDag'],true))
                if (await index.name(paint.name) === 'gradFill') throw new Error('Unsupported PPTX gradient shape geometry');
              break;
            }
            geometryKind = preset === 'ellipse' ? 1 : preset === 'triangle' ? 2 : preset === 'roundRect' ? 3 : preset === 'diamond' ? 4 : preset === 'star5' ? 5 : 0;
            let directLine: OfficeElement | undefined;
            for await (const line of index.elements(properties.open+1,properties.end,['ln'],true)) {
              directLine = line;
              const widthRange = await index.attribute(line,'w');
              const width = widthRange ? await numeric(index,widthRange) : 12700;
              if (width === undefined || !Number.isFinite(width) || width < 0) throw new Error('Invalid PPTX outline width');
              for await (const dash of index.elements(line.open+1,line.end,['prstDash','custDash'],true)) {
                const range = await index.attribute(dash,'val');
                const preset = await index.name(dash.name) === 'prstDash' && range && range.length <= 64 ? await attributeText(index,dash,'val') : undefined;
                strokePattern = pptxOutlinePatterns.findIndex(pattern => pattern.preset === preset);
              }
              if (strokePattern < 0) break;
              for await (const paint of index.elements(line.open+1,line.end,['solidFill','noFill'],true)) {
                if (await index.name(paint.name) === 'noFill') break;
                for await (const color of index.elements(paint.open+1,paint.end,['srgbClr','schemeClr'],true)) {
                  const resolved = await textStyles!.paintColor(index,color);
                  if (resolved === undefined) continue;
                  stroke = resolved;
                  strokeWidth = width/12700;
                  for await (const alpha of index.elements(color.open+1,color.end,['alpha'],true,true)) {
                    const range = await index.attribute(alpha,'val'), amount = range ? await numeric(index,range) : undefined;
                    if (amount === undefined || amount < 0 || amount > 100000) throw new Error('Invalid PPTX outline alpha');
                    strokeOpacity = amount/100000;
                  }
                  break;
                }
                break;
              }
              break;
            }
            // Imported shapes default to round. A direct join overrides the
            // selected theme line; an omitted direct join keeps that default.
            for (const [owner,line] of [[themeLines?.index,themeLine],[index,directLine]] as const) {
              if (!owner || !line) continue;
              for await (const join of owner.elements(line.open+1,line.end,['round','bevel','miter'],true)) {
                const kind = await owner.name(join.name);
                strokeJoin = kind === 'round' ? 1 : kind === 'bevel' ? 2 : 0;
                miterLimit = 10;
                if (strokeJoin === 0) {
                  const range = await owner.attribute(join,'lim'), limit = range ? await numeric(owner,range) : 800000;
                  if (limit === undefined || !Number.isFinite(limit) || limit < 0) throw new Error('Invalid PPTX miter limit');
                  // DrawingML uses thousandths of a percent; PDF requires >= 1.
                  miterLimit = Math.max(1,limit/100000);
                }
                break;
              }
            }
            // Theme effects are defaults; a direct outer shadow takes precedence.
            for (const [owner,source] of [[themeEffects?.index,themeEffect],[index,properties]] as const) {
              if (!owner || !source) continue;
              for await (const effects of owner.elements(source.open+1,source.end,['effectLst'],true)) {
                for await (const outer of owner.elements(effects.open+1,effects.end,['outerShdw'],true)) {
                  shadow = undefined;
                  const values: Record<string,number> = {};
                  for (const [name,fallback] of [['blurRad',0],['dist',0],['dir',0],['sx',100000],['sy',100000],['kx',0],['ky',0]] as const) {
                    const range = await owner.attribute(outer,name), value = range ? await numeric(owner,range,true) : fallback;
                    if (value === undefined || !Number.isFinite(value)) throw new Error('Invalid PPTX shadow geometry');
                    values[name] = value;
                  }
                  if (values.dist! < 0 || values.blurRad! < 0) throw new Error('Invalid PPTX shadow geometry');
                  // LibreOffice ignores skew but keeps the ordinary outer shadow.
                  // LibreOffice applies both scales only when sx differs from 100%.
                  const scaleY = values.sx === 100000 ? 1 : values.sy!/100000;
                  if (values.sx === 0 || scaleY === 0) continue;
                  const alignment = await owner.attribute(outer,'algn');
                  if (alignment && alignment.length > 64) throw new Error('Invalid PPTX shadow alignment');
                  for await (const color of owner.elements(outer.open+1,outer.end,['srgbClr','schemeClr'],true)) {
                    const paint = await textStyles!.paintColor(owner,color);
                    if (paint === undefined) continue;
                    let shadowOpacity = 1;
                    for await (const alpha of owner.elements(color.open+1,color.end,['alpha'],true,true)) {
                      const range = await owner.attribute(alpha,'val'), amount = range ? await numeric(owner,range) : undefined;
                      if (amount === undefined || amount < 0 || amount > 100000) throw new Error('Invalid PPTX shadow alpha');
                      shadowOpacity = amount/100000;
                    }
                    const rotate = await attributeText(owner,outer,'rotWithShape');
                    if (shadowOpacity > 0) shadow = {color:paint,opacity:shadowOpacity,blur:values.blurRad!/12700,scaleX:values.sx!/100000,scaleY,alignment:await attributeText(owner,outer,'algn') ?? 'ctr',distance:values.dist!/12700,direction:values.dir!/60000,rotate:rotate !== '0' && rotate !== 'false'};
                    break;
                  }
                  break;
                }
                break;
              }
            }
            for await (const solid of index.elements(properties.open+1,properties.end,['solidFill','gradFill','noFill','ln','effectLst','effectDag'],true)) {
              const kind = await index.name(solid.name);
              if (kind === 'noFill') break;
              if (kind === 'gradFill') { gradient = await retainPptxGradient(index,solid,presentation.gradientStops,textStyles!); break; }
              if (kind !== 'solidFill') continue;
              for await (const color of index.elements(solid.open+1,solid.end,['srgbClr','schemeClr'],true)) {
                const paint = await textStyles!.paintColor(index,color);
                if (paint === undefined) continue;
                fill = paint;
                for await (const alpha of index.elements(color.open+1,color.end,['alpha'],true,true)) {
                  const range = await index.attribute(alpha,'val'), amount = range ? await numeric(index,range) : undefined;
                  if (amount === undefined || amount < 0 || amount > 100000) throw new Error('Invalid PPTX shape alpha');
                  opacity = amount/100000;
                }
              }
              break;
            }
            break;
          }
          if (!gradient && paragraphs === first && (fill < 0 || opacity === 0) && (stroke < 0 || strokeWidth === 0 || strokeOpacity === 0)) continue;
          let leftInset=91440,topInset=45720,rightInset=91440,bottomInset=45720,anchor=0,wrap=true,autoFit=false;
          for await(const body of index.elements(shape.open+1,shape.end,['bodyPr'],true)){
            wrap=await attributeText(index,body,'wrap')!=='none';
            for(const name of ['lIns','tIns','rIns','bIns']){
              const range=await index.attribute(body,name),value=range?await numeric(index,range,true):undefined;
              if(value===undefined)continue;
              if(!Number.isFinite(value))throw new Error('Invalid PPTX text box inset');
              if(name==='lIns')leftInset=value;else if(name==='tIns')topInset=value;else if(name==='rIns')rightInset=value;else bottomInset=value;
            }
            const range=await index.attribute(body,'anchor');
            if(range&&range.length>64)throw new Error('Invalid PPTX text anchor');
            const value=await attributeText(index,body,'anchor');
            anchor=value==='b'?1:value==='ctr'?0.5:0;
            for await(const fit of index.elements(body.open+1,body.end,['spAutoFit'],true,true)){autoFit=Boolean(fit);break;}
            break;
          }
          for await(const properties of index.elements(shape.open+1,shape.end,['spPr'])){
            for await(const transform of index.elements(properties.open+1,properties.end,['xfrm'])){
              const off=await pair(index,transform.open+1,transform.end,'off','x','y',true),extent=await pair(index,transform.open+1,transform.end,'ext','cx','cy');
              if(!off||!extent||![...off,...extent].every(Number.isFinite)||extent[0]<=0||extent[1]<=0)throw new Error('Invalid PPTX text box placement');
              const angle=await rotation(index,transform,'text box');
              const flipRange=await index.attribute(transform,'flipV');
              if(flipRange&&flipRange.length>64)throw new Error('Invalid PPTX shape reflection');
              const flip=(await attributeText(index,transform,'flipV'))?.trim();
              if(flip!==undefined&&!['1','0','true','false'].includes(flip))throw new Error('Invalid PPTX shape reflection');
              const flipV=flip==='1'||flip==='true';
              const {groupX=0,groupY=0,groupScaleX=1,groupScaleY=1,groupAngle=0}=shape;
              const width=extent[0]*groupScaleX,height=extent[1]*groupScaleY;
              const centerX=off[0]*groupScaleX+width/2,centerY=off[1]*groupScaleY+height/2;
              const cos=Math.cos(groupAngle*Math.PI/180),sin=Math.sin(groupAngle*Math.PI/180);
              // The renderer rotates locally about the box center. Move that center
              // through the parent transform before adding the inherited rotation.
              // Reflect the frame, then lay out readable text with its authored alignment.
              const x=groupX+cos*centerX-sin*centerY-Math.abs(width)/2;
              const y=groupY+sin*centerX+cos*centerY-height/2;
              if (shadow && (gradient || fill >= 0) && opacity > 0) {
                const direction = (shadow.direction + (shadow.rotate ? (groupScaleX<0?-angle:angle)+groupAngle : 0))*Math.PI/180;
                const dx = shadow.distance*Math.cos(direction), dy = shadow.distance*Math.sin(direction);
                const shadowWidth = Math.abs(width)/12700*shadow.scaleX;
                const shadowHeight = height/12700*shadow.scaleY;
                const anchorX = ['l','tl','bl'].includes(shadow.alignment) ? 0 : ['r','tr','br'].includes(shadow.alignment) ? 1 : 0.5;
                const anchorY = ['t','tl','tr'].includes(shadow.alignment) ? 0 : ['b','bl','br'].includes(shadow.alignment) ? 1 : 0.5;
                // Scale around the authored anchor before normalizing reflected bounds.
                await presentation.boxes.add([first,0,x/12700+dx+(Math.abs(width)/12700-shadowWidth)*anchorX+Math.min(0,shadowWidth),(slideCy-y)/12700-dy-(height/12700-shadowHeight)*anchorY-Math.min(0,shadowHeight),Math.abs(shadowWidth),Math.abs(shadowHeight),18,((groupScaleX<0?-angle:angle)+groupAngle)%360,0,0,0,1,0,shadow.color,shadow.opacity,0,0,geometryKind,shadow.blur,-1,0,0,1,0,1,10]);
              }
              if (gradient) {
                const flipHRange = await index.attribute(transform,'flipH');
                if (flipHRange && flipHRange.length > 16) throw new Error('Invalid PPTX gradient reflection');
                const flipH = await attributeText(index,transform,'flipH');
                if (flipH !== undefined && !['0','1','false','true'].includes(flipH)) throw new Error('Invalid PPTX gradient reflection');
                await presentation.gradients.add([presentation.boxes.count,gradient.first,gradient.count,gradient.angle,Number(gradient.scaled),Number((flipH === '1' || flipH === 'true') !== (groupScaleX < 0)),gradient.path,Number(gradient.rotate),gradient.flip,...gradient.tile,...gradient.focus,Number(gradient.transparent)]);
              }
              for await (const properties of index.elements(shape.open+1,shape.end,['cNvPr'])) {
                for await (const link of index.elements(properties.open+1,properties.end,['hlinkClick'],true)) {
                  if (await attributeText(index,link,'action') !== 'ppaction://hlinksldjump') continue;
                  const id = await attributeSpan(index,link,'id'), target = id && await slideLinks.get(id);
                  if (!target) continue;
                  const angleRadians = -((groupScaleX<0?-angle:angle)+groupAngle)*Math.PI/180;
                  const cx = (x+Math.abs(width)/2)/12700, cy = (slideCy-y-height/2)/12700;
                  const corners = [-1,1].flatMap(dx => [-1,1].map(dy => {
                    const px = cx + (dx*Math.abs(width)*Math.cos(angleRadians)-dy*height*Math.sin(angleRadians))/25400;
                    const py = cy + (dx*Math.abs(width)*Math.sin(angleRadians)+dy*height*Math.cos(angleRadians))/25400;
                    return notesPage ? [thumbnail.x+px*thumbnail.width/(slideCx/12700),thumbnail.y+py*thumbnail.height/(slideCy/12700)] : [px,py];
                  }));
                  await pdf!.link(target,[Math.min(...corners.map(p=>p[0]!)),Math.min(...corners.map(p=>p[1]!)),Math.max(...corners.map(p=>p[0]!)),Math.max(...corners.map(p=>p[1]!))]);
                }
              }
              await presentation.boxes.add([first,paragraphs-first,x/12700,(slideCy-y)/12700,Math.abs(width)/12700,height/12700,18,((groupScaleX<0?-angle:angle)+groupAngle)%360,leftInset/12700,topInset/12700,rightInset/12700,Number(wrap),Number(autoFit),fill,opacity,bottomInset/12700,anchor,geometryKind,0,stroke,strokeWidth,strokePattern,strokeOpacity,Number(flipV),strokeJoin,miterLimit]);
              break;
            }
            break;
          }
        }
      }
      if(!paragraphs&&!pdf)await paragraph(await literal(`Slide ${slide+1}`));
      if(presentation){
        const relationships=new SpanMap(storage,signal),path=await key(row),slash=path.lastIndexOf('/'),rels=await resource(path.slice(0,slash+1)+'_rels/'+path.slice(slash+1)+'.rels');
        if(rels){const owner=await open(rels);try{for await(const element of owner.elements(0,owner.count,['Relationship'],true,true)){
          const id=await attributeSpan(owner,element,'Id'),target=await attributeText(owner,element,'Target');
          if(id&&target&&await attributeText(owner,element,'TargetMode')!=='External')await relationships.set(id,await literal(resolvePath('/'+path.slice(0,slash),target).slice(1)));
        }}finally{await owner.xml.close();}}
        for await (const frame of index.elements(0,index.count,['graphicFrame'])) {
          for await (const chart of index.elements(frame.open+1,frame.end,['chart'],true,true)) {
            const id=await attributeSpan(index,chart,'id'),target=id?await relationships.get(id):undefined,source=target?await resources.get(target):undefined;
            if(!source)throw new Error('Missing referenced PPTX chart');
            const off=await pair(index,frame.open+1,frame.end,'off','x','y',true),extent=await pair(index,frame.open+1,frame.end,'ext','cx','cy');
            if(!off||!extent||![...off,...extent].every(Number.isFinite)||extent[0]<=0||extent[1]<=0)throw new Error('Invalid PPTX chart placement');
            const owner=await open(source);
            try { await renderRetainedPptxChart(pdf!,storage,owner,{x:off[0]/12700,y:(slideCy-off[1]-extent[1])/12700,width:extent[0]/12700,height:extent[1]/12700},signal,async () => {
              const layout = await inheritedPart(path,'slideLayout'), master = layout && await inheritedPart(layout.name,'slideMaster');
              const theme = master && await inheritedPart(master.name,'theme');
              let chartPath = ''; const decoder = new TextDecoder();
              for await (const bytes of read(target!)) chartPath += decoder.decode(bytes,{stream:true});
              chartPath += decoder.decode();
              const override = await inheritedPart(chartPath,'themeOverride'), accents: (number | undefined)[] = Array(6).fill(undefined);
              // Keep only six scalars in memory; theme XML stays in caller-owned storage.
              for (const part of [theme,override]) {
                if (!part) continue;
                const colors = await open(part.source);
                try {
                  for await (const scheme of colors.elements(0,colors.count,['clrScheme'])) {
                    for (let slot=0;slot<6;slot++) {
                      for await (const accent of colors.elements(scheme.open+1,scheme.end,['accent'+(slot+1)])) {
                        for await (const color of colors.elements(accent.open+1,accent.end,['srgbClr','sysClr'],true)) {
                          const attribute = await colors.name(color.name) === 'sysClr' ? 'lastClr' : 'val';
                          const range = await colors.attribute(color,attribute);
                          if (!range || range.length > 64) throw new Error('Invalid PPTX theme color');
                          const rgb = await attributeText(colors,color,attribute);
                          if (rgb?.length !== 6 || [...rgb].some(char => !'0123456789abcdefABCDEF'.includes(char))) throw new Error('Invalid PPTX theme color');
                          accents[slot] = parseInt(rgb,16); break;
                        }
                        break;
                      }
                    }
                    break;
                  }
                } finally { await colors.xml.close(); }
              }
              return accents;
            },textStyles!.fonts); }
            finally { await owner.xml.close(); }
          }
        }
        for await(const pic of index.elements(0,index.count,['pic'])){
          let media:SofficeSnapshot|undefined;
          for await(const blip of index.elements(pic.open+1,pic.end,['blip'],true,true)){
            const embed=await attributeSpan(index,blip,'embed'),target=embed?await relationships.get(embed):undefined;
            if(target)media=await resources.get(target);
            break;
          }
          if(!media)throw new Error('Missing referenced PPTX image');
          const off=await pair(index,pic.open+1,pic.end,'off','x','y',true),extent=await pair(index,pic.open+1,pic.end,'ext','cx','cy');
          if(!off||!extent||![...off,...extent].every(Number.isFinite)||extent[0]<=0||extent[1]<=0)throw new Error('Invalid PPTX picture placement');
          const x=off[0]/12700,y=(slideCy-off[1]-extent[1])/12700,width=extent[0]/12700,height=extent[1]/12700;
          const crop = await docxImageCrop(index,pic) ?? [0,0,0,0];
          let flipH=false,flipV=false;
          let angle=0;
          for await(const transform of index.elements(pic.open+1,pic.end,['xfrm'])){
            for (const name of ['flipH','flipV']) {
              const range=await index.attribute(transform,name);
              if(!range)continue;
              if(range.length>64)throw new Error('Invalid PPTX picture reflection');
              const value=(await attributeText(index,transform,name))!.trim();
              if(!['1','0','true','false'].includes(value))throw new Error('Invalid PPTX picture reflection');
              const flipped=value==='1'||value==='true';
              if(name==='flipH')flipH=flipped;else flipV=flipped;
            }
            const range=await index.attribute(transform,'rot');
            if(range){
              let value='';
              for await(const bytes of index.xml.value(range,true)){
                if(value.length+bytes.length>64)throw new Error('Invalid PPTX picture rotation');
                value+=new TextDecoder().decode(bytes);
              }
              value=value.trim();const digits=value.startsWith('-')||value.startsWith('+')?value.slice(1):value;
              if(!digits||[...digits].some(char=>char<'0'||char>'9'))throw new Error('Invalid PPTX picture rotation');
              angle=Number(value);
              if(!Number.isInteger(angle)||angle < -2147483648||angle > 2147483647)throw new Error('Invalid PPTX picture rotation');
            }
            break;
          }
          await presentation.images.add([media.position,media.size,x,y,width,height,(angle%21600000)/60000,...crop,Number(flipH),Number(flipV)]);
        }
      }
      let tableStyles: OfficeXml | undefined;
      let tableStylesRead=false;
      for await(const frame of index.elements(0,index.count,['graphicFrame'])){
        for await(const table of index.elements(frame.open+1,frame.end,['tbl'])){
          if(presentation&&!tableStylesRead){
            const part=await inheritedPart('ppt/presentation.xml','tableStyles');
            const source=part?.source??await resource('ppt/tableStyles.xml');
            if(source){tableStyles=await open(source);styleParts.push(tableStyles);}
            tableStylesRead=true;
          }
          const first=presentation?.cells.snapshot().count??0,firstCell=presentation?.cellLayouts.count??0,firstRow=presentation?.rowHeights.count??0;presentation?.cells.beginTable();
          const firstColumn=presentation?.columnWidths.count??0;let gridWidth=0;
          if(presentation)for await(const grid of index.elements(table.open+1,table.end,['tblGrid'])){
            for await(const column of index.elements(grid.open+1,grid.end,['gridCol'],true)){
              const attribute=await index.attribute(column,'w'),width=attribute?await numeric(index,attribute):undefined;
              const emu=width!==undefined && Number.isSafeInteger(width) && width>0?width:0;
              await presentation.columnWidths.add([emu]);gridWidth+=emu>0?emu:NaN;
              await yieldTurn(signal);
            }
          }
          const columnCount=(presentation?.columnWidths.count??0)-firstColumn;
          const style=presentation?await pptxTableStyle(index,table,tableStyles,textStyles!):undefined;
          let rowIndex=0,hasBorders=false;
          for await(const row of index.elements(table.open+1,table.end,['tr'])){
            // PDF cells own their text; flattened rows are only for text/markup exports.
            const cells=presentation?undefined:new RetainedSpans(storage,signal);let cellCount=0,coveredColumns=0;
            for await(const cell of index.elements(row.open+1,row.end,['tc'])){
              const cellStyle=style?.(rowIndex,cellCount);
              if(cellCount++)await cells?.add(tab);
              if(presentation){
                const spanAttribute=await index.attribute(cell,'gridSpan'),authoredSpan=spanAttribute?await numeric(index,spanAttribute):1;
                const horizontalSpan=coveredColumns?0:Number.isSafeInteger(authoredSpan)&&authoredSpan!>0?authoredSpan!:1;
                coveredColumns=coveredColumns?coveredColumns-1:horizontalSpan-1;
                const spanRange=await index.attribute(cell,'rowSpan'),mergeRange=await index.attribute(cell,'vMerge');
                const rowSpan=spanRange?await numeric(index,spanRange):1,merge=mergeRange?await index.name(mergeRange):'';
                const verticalSpan=merge==='1'||merge==='true'?0:Number.isSafeInteger(rowSpan)&&rowSpan!>0?rowSpan!:1;
                await presentation.cellSpans.add([verticalSpan]);
                const first=presentation.cellParagraphs.count,values=new RetainedSpans(storage,signal);
                const paragraphs=index.elements(cell.open+1,cell.end,['p']);
                if(horizontalSpan&&verticalSpan)for await(const paragraph of paragraphs){
                  const firstRun=presentation.runs.count,value=await text(index,paragraph,cell,presentation,cellStyle?.bold);
                  await values.add(value);
                  await presentation.cellParagraphs.add([value.position,value.size,firstRun,presentation.runs.count-firstRun,await textStyles?.defaultProperty('alignment',index,paragraph,cell)??0,-1]);
                }
                if(horizontalSpan&&verticalSpan && presentation.cellParagraphs.count===first){
                  const firstRun=presentation.runs.count,value=await text(index,cell,undefined,presentation,cellStyle?.bold);
                  await values.add(value);
                  await presentation.cellParagraphs.add([value.position,value.size,firstRun,presentation.runs.count-firstRun,0,-1]);
                }
                const margins=[7.2,7.2,3.6,3.6],borders=Array<number>(12).fill(NaN);let fill=cellStyle!.fill,anchor=0,direction=0;
                for await(const properties of index.elements(cell.open+1,cell.end,['tcPr'],true)){
                  const range=await index.attribute(properties,'anchor');
                  if(range&&range.length>64)throw new Error('Invalid PPTX table cell anchor');
                  const value=await attributeText(index,properties,'anchor');
                  anchor=value==='b'?1:value==='ctr'?0.5:0;
                  const directionRange=await index.attribute(properties,'vert');
                  if(directionRange&&directionRange.length>64)throw new Error('Invalid PPTX table cell direction');
                  const vertical=await attributeText(index,properties,'vert');
                  direction=vertical==='vert'?1:vertical==='vert270'?-1:0;
                  fill=await pptxTableCellFill(index,properties,textStyles!)??fill;
                  await pptxTableCellBorders(index,properties,textStyles!,borders);
                  for(const [offset,name] of ['marL','marR','marT','marB'].entries()){
                    const range=await index.attribute(properties,name),value=range?await numeric(index,range):undefined;
                    if(value!==undefined && Number.isFinite(value) && value>=0){
                      margins[offset]=value/12700;
                    }
                  }
                }
                hasBorders ||= borders.some(value=>!Number.isNaN(value));
                await presentation.cellBorders.add(borders);
                await presentation.cellFills.add([fill]);
                await presentation.cellLayouts.add([first,presentation.cellParagraphs.count-first,...margins,horizontalSpan,anchor,direction]);
                await presentation.cells.cell(await values.finish());
              }else await cells?.add(await text(index,cell));
            }
            if(presentation && cellCount) {
              const height=await index.attribute(row,'h'),emu=height?await numeric(index,height):undefined;
              await presentation.rowHeights.add([emu!==undefined && Number.isFinite(emu)?emu/12700:22]);
            }
            rowIndex++;
            await presentation?.cells.endRow();
            if(cellCount&&cells)await paragraph(await cells.finish());
          }
          if(presentation){
            await presentation.cells.endTable();
            if(presentation.cells.snapshot().count>first){
              const off=await pair(index,frame.open+1,frame.end,'off','x','y',true),extent=await pair(index,frame.open+1,frame.end,'ext','cx','cy');
              const ox=off?.[0]??Math.round(slideCx*0.08),oy=off?.[1]??Math.round(slideCy*0.22),cx=extent?.[0]??Math.round(slideCx*0.84);
              if(![ox,oy,cx].every(Number.isFinite))throw new Error('Invalid PPTX table placement');
              await presentation.tables.add([first,ox/12700,(slideCy-oy)/12700,cx/12700,firstCell,firstRow,firstColumn,columnCount,gridWidth,Number(hasBorders)]);
            }
          }
          break;
        }
      }
      if(pdf&&presentation) {
        await renderRetainedSlide(pdf,storage,presentation,signal,slideCy/12700);
        if (notesPage) {
          const {x,y,width,height} = thumbnail;
          await pdf.append(`Q\nq\n0.75 0.75 0.75 RG\n0.1 w\n${[x,y,width,height].map(formatPdfNumber).join(' ')} re S\nQ\n`);
          const notesPresentation = new RetainedSlide(storage,signal); textStyles = undefined;
          if (notesIndex) for await (const shape of shapes(notesIndex)) {
            if (!await visibleShape(notesIndex,shape,false)) continue;
            const type = await placeholder(notesIndex,shape);
            if (type === 'sldImg') continue;
            const first = notesPresentation.paragraphs.count;
            for await (const para of notesIndex.elements(shape.open+1,shape.end,['p'])) {
              const firstRun = notesPresentation.runs.count, value = await text(notesIndex,para,shape,notesPresentation);
              if (!value.size) continue;
              let alignment = 0;
              for await (const properties of notesIndex.elements(para.open+1,para.end,['pPr'],true)) {
                const range = await notesIndex.attribute(properties,'algn');
                if (range && range.length > 64) throw new Error('Invalid PPTX paragraph alignment');
                const value = await attributeText(notesIndex,properties,'algn');
                alignment = value === 'r' ? 1 : value === 'ctr' ? 0.5 : 0;
                break;
              }
              await notesPresentation.paragraphs.add([value.position,value.size,firstRun,notesPresentation.runs.count-firstRun,alignment,await lineSpacing(notesIndex,para)]);
            }
            if (type === 'sldNum' && notesPresentation.paragraphs.count === first) {
              const value = await literal(String(slide+1));
              await notesPresentation.paragraphs.add([value.position,value.size,0,0,0,-1]);
            }
            const count = notesPresentation.paragraphs.count-first;
            if (!count) continue;
            const {x,y,width,height} = await notesPlacement(notesIndex,shape,type);
            const owners: [OfficeXml, OfficeElement][] = [[notesIndex,shape]];
            if (notesMaster && type) for await (const inherited of shapes(notesMaster)) {
              if (await placeholder(notesMaster,inherited) !== type) continue;
              owners.unshift([notesMaster,inherited]); break;
            }
            // Master properties inherit individually; an authored zero overrides them.
            const insets = [91440,45720,91440,45720]; let anchor = 0;
            for (const [owner,box] of owners) for await (const body of owner.elements(box.open+1,box.end,['bodyPr'],true)) {
              for (const [field,name] of ['lIns','tIns','rIns','bIns'].entries()) {
                const range = await owner.attribute(body,name), value = range ? await numeric(owner,range,true) : undefined;
                if (value === undefined) continue;
                if (!Number.isFinite(value)) throw new Error('Invalid PPTX text box inset');
                insets[field] = value;
              }
              const range = await owner.attribute(body,'anchor');
              if (range && range.length > 64) throw new Error('Invalid PPTX text anchor');
              const value = await attributeText(owner,body,'anchor');
              if (value !== undefined) anchor = value === 'b' ? 1 : value === 'ctr' ? 0.5 : 0;
              break;
            }
            await notesPresentation.boxes.add([first,count,x,y+height,width,height,18,0,insets[0]!/12700,insets[1]!/12700,insets[2]!/12700,1,0,-1,1,insets[3]!/12700,anchor,0,0,-1,0,0,1,0,1,10]);
          }
          await renderRetainedSlide(pdf,storage,notesPresentation,signal,notesCy/12700);
          await pdf.finishPage({width:notesCx/12700,height:notesCy/12700});
        } else await pdf.finishPage();
      }
      if(output&&!markup&&!pdf&&paragraphs===1)await result.add(newline);
      failed=false;
    }finally{
      try { await Promise.all(styleParts.map(part => part.xml.close().catch(error=>{if(!failed)throw error;}))); }
      finally { await xml.close().catch(error=>{if(!failed)throw error;}); }
    }
  }
  if(markup)await result.add(await literal(html?'</body></html>\n':docxDocumentSuffix));
  if(pdf){const archive=await pdf.save({title:documentTitle,creator:"LibreOffice Impress (@poe-code/pdf-ast)",width:slideCx/12700,height:slideCy/12700,filterOptions:output?.filterOptions,slidesAndNotes:exportNotes&&!onlyNotes}),position=storage.allocate(archive.size);let written=0;for await(const bytes of archive.read()){await storage.write(position+written,bytes);written+=bytes.length;}return {position,size:archive.size};}
  return result.finish();
}
