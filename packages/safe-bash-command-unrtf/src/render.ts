import { Budget, UnrtfError, type UnrtfOptions } from './contracts.js';
import { createRtfExtractor, extractRtf } from './extract.js';
import { PersonalityRenderer } from './personality.js';
import { renderMetadata } from './metadata.js';

export interface UnrtfRenderOptions extends UnrtfOptions { format: string; quiet?:boolean; noremap?:boolean; inline?:boolean; simple?:boolean; personality?:Readonly<Record<string,string>>; writePicture?:(name:string,data:Uint8Array) => void | Promise<void> }
interface Style { bold:boolean; italic:boolean; underline:boolean; strike:boolean; font?:number; size?:number; color?:string; script?:'super'|'sub'|undefined; alignment?:'left'|'right'|'center'|'justify'|undefined }
const normal: Style = {bold:false,italic:false,underline:false,strike:false};

/** Strict UTF-8 projection. This is deliberately not a GNU output personality. */
export async function* renderRtf(source:AsyncIterable<Uint8Array>, options:UnrtfRenderOptions, budget = new Budget(options)):AsyncGenerator<Uint8Array> {
  if (options.profile === 'gnu-0.21.10') { yield* renderPersonality(source,options,budget); return; }
  const encoder = new TextEncoder(), html = options.format === 'html';
  if (!html && options.format !== 'text') throw new UnrtfError('E_PROFILE','Unsupported output format',0);
  let style = {...normal}, paragraph = false, table = false, row = false, cell = false;
  let defaultFont:number | undefined;
  const stack:Style[] = [], fonts = new Map<number,string>(), colors = new Map<number,string | undefined>();
  const emit = (text:string, offset:number):Uint8Array => {
    // Buffered runs and their encoded markup are charged before allocation.
    budget.charge('work',text.length,offset);
    let length = 0;
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if (code <= 0x7f) length += 1;
      else if (code <= 0x7ff) length += 2;
      else if (code >= 0xd800 && code <= 0xdbff) { length += 4; i++; }
      else length += 3;
    }
    budget.charge('outputBytes',length,offset);
    const working = text.length * 2 + length;
    budget.charge('retainedBytes',working,offset);
    try { return encoder.encode(text); } finally { budget.release('retainedBytes',working); }
  };
  let textBuf = '', textRetained = 0;
  const queueText = (text:string, offset:number):void => {
    budget.charge('work',text.length,offset);
    let length = 0;
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if (code <= 0x7f) length += 1;
      else if (code <= 0x7ff) length += 2;
      else if (code >= 0xd800 && code <= 0xdbff) { length += 4; i++; }
      else length += 3;
    }
    budget.charge('outputBytes',length,offset);
    const working = text.length * 2 + length;
    budget.charge('retainedBytes',working,offset);
    textRetained += working;
    textBuf += text;
  };
  const flushTextBuf = ():Uint8Array => {
    budget.check(0);
    try { return encoder.encode(textBuf); }
    finally {
      textBuf = '';
      budget.release('retainedBytes',textRetained);
      textRetained = 0;
    }
  };
  const endParagraph = ():string => { if (!paragraph) return ''; paragraph = false; return '</p>'; };
  const beginText = (alignment = style.alignment):string => {
    if (table) { if (!row) throw new UnrtfError('E_PARSE','Text outside table row',0); if (!cell) { cell = true; return alignment ? '<td style="text-align:' + alignment + '">' : '<td>'; } return ''; }
    if (!paragraph) { paragraph = true; return alignment ? '<p style="text-align:' + alignment + '">' : '<p>'; } return '';
  };
  const styled = (text:string, style:Style):string => {
    let start = '', end = '';
    for (const [enabled,tag] of [[style.bold,'strong'],[style.italic,'em'],[style.underline,'u'],[style.strike,'s'],[style.script === 'super','sup'],[style.script === 'sub','sub']] as const)
      if (enabled) { start += `<${tag}>`; end = `</${tag}>` + end; }
    const css:string[] = [];
    const fontId = style.font ?? defaultFont;
    const font = fontId === undefined ? undefined : fonts.get(fontId);
    if (font !== undefined) {
      budget.charge('work',font.length * 2,0);
      budget.bound('retainedBytes',font.length * 16,0);
      let name = '';
      for (const char of font) {
        const code = char.codePointAt(0)!;
        name += code >= 65 && code <= 90 || code >= 97 && code <= 122 || code >= 48 && code <= 57 || char === ' ' || char === '-' ? char : '\\' + code.toString(16) + ' ';
      }
      css.push('font-family:&#39;' + name + '&#39;');
    }
    if (style.size !== undefined) css.push('font-size:' + style.size / 2 + 'pt');
    if (style.color !== undefined) css.push('color:' + style.color);
    if (css.length) { start += '<span style="' + css.join(';') + '">'; end = '</span>' + end; }
    return start + text + end;
  };
  let run = '', runStyle:Style = {...normal}, runOffset = 0;
  const flush = ():Uint8Array | undefined => {
    if (!run) return undefined;
    try { return emit(beginText(runStyle.alignment) + styled(run,runStyle),runOffset); }
    finally { budget.release('retainedBytes',run.length * 2); run = ''; }
  };
  const sameStyle = ():boolean => runStyle.bold === style.bold && runStyle.italic === style.italic &&
    runStyle.underline === style.underline && runStyle.strike === style.strike && runStyle.script === style.script && runStyle.alignment === style.alignment &&
    runStyle.font === (style.font ?? defaultFont) && runStyle.size === style.size && runStyle.color === style.color;
  let preamble:Uint8Array | undefined;
  let failed = false;
  const extractor = createRtfExtractor(source, options, budget, false);
  try {
    // Admit markup before input acquisition, but do not publish a document
    // until the source has produced an event (opening a VFS file can fail).
    preamble = html ? emit('<!DOCTYPE html><html><body>',0) : undefined;
    if (preamble) budget.charge('retainedBytes',preamble.length,0);
    for (;;) {
      const next = extractor.next();
      let event;
      if (next instanceof Promise) {
        if (textBuf) {
          next.catch(() => {});
          yield flushTextBuf();
          budget.check(0);
        }
        event = await next;
      } else {
        event = next;
      }
      if (!event) break;
      if (preamble) {
        const bytes = preamble;
        budget.release('retainedBytes',bytes.length); preamble = undefined;
        yield bytes;
      }
      budget.charge('work',1,event.offset);
      if (event.kind === 'open') {
        budget.charge('retainedBytes',48,event.offset); stack.push(style); style = {...style};
      } else if (event.kind === 'close') {
        style = stack.pop()!; budget.release('retainedBytes',48);
      } else if (event.kind === 'metadata') {
        if (textBuf) yield flushTextBuf();
        const bytes = flush(); if (bytes) yield bytes;
        if (html) yield emit(endParagraph(),event.offset);
        budget.bound('retainedBytes',event.text.length * 12,event.offset);
        yield emit(renderMetadata(event,html),event.offset);
      } else if (event.kind === 'picture' && options.writePicture) {
        if (textBuf) yield flushTextBuf();
        const bytes = flush(); if (bytes) yield bytes;
        budget.charge('outputBytes',event.data.length,event.offset);
        await options.writePicture(event.name,event.data); budget.check(event.offset);
        yield emit(html ? beginText() + '<img src="'+event.name+'">' : event.name,event.offset);
      } else if (event.kind === 'font') {
        fonts.set(event.font.id,event.font.name);
      } else if (event.kind === 'color') {
        colors.set(event.index,event.rgb);
      } else if (event.kind === 'text') {
        if (!html) {
          queueText(event.text,event.offset);
          if (textBuf.length >= 4096) { yield flushTextBuf(); budget.check(event.offset); }
          continue;
        }
        if (table && !row) {
          const bytes = flush(); if (bytes) yield bytes;
          yield emit('</tbody></table>',event.offset); table = false;
        }
        for (const char of event.text) {
          if (char === '\n') {
            const bytes = flush(); if (bytes) yield bytes;
            yield emit(table || event.boundary === 'line' ? beginText() + '<br>' : paragraph ? endParagraph() : beginText() + endParagraph(),event.offset);
          } else {
            if (run && !sameStyle()) { const bytes = flush(); if (bytes) yield bytes; }
            if (!run) {
              runStyle = {...style};
              const font = style.font ?? defaultFont;
              if (font !== undefined) runStyle.font = font;
              runOffset = event.offset;
            }
            const escaped = char === '&' ? '&amp;' : char === '<' ? '&lt;' : char === '>' ? '&gt;' : char === '\t' ? '&#9;' : char;
            budget.charge('retainedBytes',escaped.length * 2,event.offset);
            run += escaped;
          }
        }
      } else if (event.kind === 'control') {
        const {name,parameter,offset} = event;
        if (html && (name === 'trowd' || name === 'cell' || name === 'row')) { const bytes = flush(); if (bytes) yield bytes; }
        if (name === 'plain') style = {...normal, alignment:style.alignment};
        else if (name === 'super' || name === 'sub' || name === 'nosupersub') style.script = name === 'nosupersub' || parameter === 0 ? undefined : name;
        else if (name === 'qc' || name === 'ql' || name === 'qr' || name === 'qj' || name === 'pard') {
          if (html) { const bytes = flush(); if (bytes) yield bytes; if (paragraph) yield emit(endParagraph(),offset); }
          style.alignment = name === 'qc' ? 'center' : name === 'ql' ? 'left' : name === 'qr' ? 'right' : name === 'qj' ? 'justify' : undefined;
        }
        else if (name === 'f' || name === 'deff') {
          if (parameter !== undefined) {
            if (name === 'deff') defaultFont = parameter;
            style.font = parameter;
          }
        } else if (name === 'fs') {
          if (parameter === undefined || parameter <= 0 || parameter > 32767) throw new UnrtfError('E_PARSE','Invalid font size',offset);
          style.size = parameter;
        } else if (name === 'cf') {
          if (parameter === undefined || !colors.has(parameter)) throw new UnrtfError('E_PARSE','Undeclared color',offset);
          const color = colors.get(parameter);
          if (color === undefined) delete style.color; else style.color = color;
        }
        else if (name === 'b') style.bold = parameter !== 0;
        else if (name === 'i') style.italic = parameter !== 0;
        else if (name === 'ul' || name === 'ulnone') style.underline = name === 'ul' && parameter !== 0;
        else if (name === 'strike') style.strike = parameter !== 0;
        else if (name === 'trowd') {
          if (row) throw new UnrtfError('E_PARSE','Nested or unterminated table row',offset);
          if (html) { const prefix = endParagraph() + (table ? '' : '<table><tbody>') + '<tr>'; table = true; yield emit(prefix,offset); }
          row = true;
        } else if (name === 'cell') {
          if (!row) throw new UnrtfError('E_PARSE','Cell outside table row',offset);
          if (html) { yield emit(cell ? '</td>' : '<td></td>',offset); cell = false; }
          else { queueText('\t',offset); if (textBuf.length >= 4096) { yield flushTextBuf(); budget.check(offset); } }
        } else if (name === 'row') {
          if (!row) throw new UnrtfError('E_PARSE','Row end outside table',offset);
          if (html) { yield emit((cell ? '</td>' : '') + '</tr>',offset); cell = false; }
          else { queueText('\n',offset); if (textBuf.length >= 4096) { yield flushTextBuf(); budget.check(offset); } }
          row = false;
        }
      }
    }
    if (textBuf) { yield flushTextBuf(); budget.check(0); }
    const bytes = flush(); if (bytes) yield bytes;
    if (row) throw new UnrtfError('E_PARSE','Unterminated table row',0);
    if (html) yield emit(endParagraph() + (table ? '</tbody></table>' : '') + '</body></html>',0);
  } catch (error) {
    failed = true;
    if (textBuf && !options.signal.aborted) yield flushTextBuf();
    throw error;
  } finally {
    budget.release('retainedBytes',textRetained);
    textRetained = 0;
    textBuf = '';
    budget.release('retainedBytes',run.length * 2); run = '';
    if (preamble) budget.release('retainedBytes',preamble.length);
    budget.release('retainedBytes',stack.length * 48);
    stack.length = 0; fonts.clear(); colors.clear();
    await extractor.close(failed);
  }
}

/** Official output templates over strict extraction, without legacy parser defects. */
async function* renderPersonality(source:AsyncIterable<Uint8Array>, options:UnrtfRenderOptions, budget:Budget):AsyncGenerator<Uint8Array> {
  const renderer = new PersonalityRenderer(options,budget), encoder = new TextEncoder();
  try {
    for await (const event of extractRtf(source,options,budget,false)) {
      if (event.kind === 'picture' && options.writePicture) {
        budget.charge('outputBytes',event.data.length,event.offset);
        await options.writePicture(event.name,event.data); budget.check(event.offset);
      }
      const text = renderer.render(event);
      if (text) yield encoder.encode(text);
    }
    const text = renderer.render(null);
    if (text) yield encoder.encode(text);
  } finally { renderer.close(); }
}

export function renderRtfSync(source: Uint8Array, options: UnrtfRenderOptions, budget = new Budget(options)): string {
  if (options.profile === "gnu-0.21.10") {
    const renderer = new PersonalityRenderer(options,budget);
    const extractor = createRtfExtractor(source, options, budget, false);
    let out = '', failed = false;
    try {
      for (;;) {
        const event = extractor.next();
        if (event instanceof Promise) throw new UnrtfError("E_PARSE", "Unexpected async event", 0);
        if (event?.kind === 'picture' && options.writePicture) {
          budget.charge('outputBytes',event.data.length,event.offset);
          const result = options.writePicture(event.name,event.data);
          if (result instanceof Promise) { result.catch(() => {}); throw new UnrtfError('E_PROFILE','Synchronous rendering requires a synchronous picture writer',event.offset); }
        }
        const text = renderer.render(event);
        budget.charge('retainedBytes',text.length * 2,event?.offset ?? 0);
        out += text;
        if (!event) return out;
      }
    } catch (error) { failed = true; throw error; }
    finally {
      budget.release('retainedBytes',out.length * 2);
      renderer.close(); void extractor.close(failed);
    }
  }
  const html = options.format === "html";
  if (!html && options.format !== "text") throw new UnrtfError("E_PROFILE", "Unsupported output format", 0);
  let style = { ...normal }, paragraph = false, table = false, row = false, cell = false;
  let defaultFont: number | undefined;
  const stack: Style[] = [], fonts = new Map<number, string>(), colors = new Map<number, string | undefined>();
  const endParagraph = (): string => { if (!paragraph) return ""; paragraph = false; return "</p>"; };
  const beginText = (alignment = style.alignment): string => {
    if (table) { if (!row) throw new UnrtfError("E_PARSE", "Text outside table row", 0); if (!cell) { cell = true; return alignment ? '<td style="text-align:' + alignment + '">' : "<td>"; } return ""; }
    if (!paragraph) { paragraph = true; return alignment ? '<p style="text-align:' + alignment + '">' : "<p>"; } return "";
  };
  const styled = (text: string, st: Style): string => {
    let start = "", end = "";
    for (const [enabled, tag] of [[st.bold, "strong"], [st.italic, "em"], [st.underline, "u"], [st.strike, "s"], [st.script === "super", "sup"], [st.script === "sub", "sub"]] as const)
      if (enabled) { start += `<${tag}>`; end = `</${tag}>` + end; }
    const css: string[] = [];
    const fontId = st.font ?? defaultFont;
    const font = fontId === undefined ? undefined : fonts.get(fontId);
    if (font !== undefined) {
      budget.charge('work',font.length * 2,0);
      budget.bound('retainedBytes',font.length * 16,0);
      let name = "";
      for (const char of font) {
        const code = char.codePointAt(0)!;
        name += code >= 65 && code <= 90 || code >= 97 && code <= 122 || code >= 48 && code <= 57 || char === " " || char === "-" ? char : "\\" + code.toString(16) + " ";
      }
      css.push("font-family:&#39;" + name + "&#39;");
    }
    if (st.size !== undefined) css.push("font-size:" + st.size / 2 + "pt");
    if (st.color !== undefined) css.push("color:" + st.color);
    if (css.length) { start += `<span style="${css.join(";")}">`; end = "</span>" + end; }
    return start + text + end;
  };
  let out = "", run = "", runStyle: Style = { ...normal }, runOffset = 0;
  const append = (text: string, offset: number): void => {
    budget.charge('work',text.length,offset);
    let bytes = 0;
    for (const char of text) {
      const code = char.codePointAt(0)!;
      bytes += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
    }
    budget.charge('outputBytes',bytes,offset);
    budget.charge('retainedBytes',text.length * 2,offset);
    out += text;
  };
  const flush = (): void => {
    if (!run) return;
    try { append(beginText(runStyle.alignment) + styled(run, runStyle),runOffset); }
    finally { budget.release('retainedBytes',run.length * 2); run = ""; }
  };
  const sameStyle = (): boolean => runStyle.bold === style.bold && runStyle.italic === style.italic &&
    runStyle.underline === style.underline && runStyle.strike === style.strike && runStyle.script === style.script && runStyle.alignment === style.alignment &&
    runStyle.font === (style.font ?? defaultFont) && runStyle.size === style.size && runStyle.color === style.color;
  const extractor = createRtfExtractor(source, options, budget, false);
  let failed = false;
  try {
    if (html) append("<!DOCTYPE html><html><body>",0);
    for (;;) {
      const event = extractor.next();
      if (event instanceof Promise) throw new UnrtfError("E_PARSE", "Unexpected async event", 0);
      if (!event) break;
      budget.charge('work',1,event.offset);
      if (event.kind === "open") {
        budget.charge('retainedBytes',48,event.offset);
        stack.push(style); style = { ...style };
      } else if (event.kind === "close") {
        style = stack.pop()!; budget.release('retainedBytes',48);
      } else if (event.kind === "metadata") {
        flush();
        if (html) append(endParagraph(),event.offset);
        budget.bound('retainedBytes',event.text.length * 12,event.offset);
        append(renderMetadata(event,html),event.offset);
      } else if (event.kind === "picture" && options.writePicture) {
        flush();
        budget.charge('outputBytes',event.data.length,event.offset);
        const result = options.writePicture(event.name,event.data);
        if (result instanceof Promise) { result.catch(() => {}); throw new UnrtfError('E_PROFILE','Synchronous rendering requires a synchronous picture writer',event.offset); }
        append(html ? beginText() + '<img src="'+event.name+'">' : event.name,event.offset);
      } else if (event.kind === "font") {
        fonts.set(event.font.id, event.font.name);
      } else if (event.kind === "color") {
        colors.set(event.index, event.rgb);
      } else if (event.kind === "text") {
        if (!html) {
          append(event.text,event.offset);
          continue;
        }
        if (table && !row) {
          flush(); append("</tbody></table>",event.offset);
          table = false;
        }
        for (const char of event.text) {
          if (char === "\n") {
            flush();
            append(table || event.boundary === "line" ? beginText() + "<br>" : paragraph ? endParagraph() : beginText() + endParagraph(),event.offset);
          } else {
            if (run && !sameStyle()) flush();
            if (!run) {
              runOffset = event.offset;
              runStyle = { ...style };
              const font = style.font ?? defaultFont;
              if (font !== undefined) runStyle.font = font;
            }
            const escaped = char === "&" ? "&amp;" : char === "<" ? "&lt;" : char === ">" ? "&gt;" : char === "\t" ? "&#9;" : char;
            budget.charge('retainedBytes',escaped.length * 2,event.offset);
            run += escaped;
          }
        }
      } else if (event.kind === "control") {
        const { name, parameter, offset } = event;
        if (html && (name === "trowd" || name === "cell" || name === "row")) flush();
        if (name === "plain") style = { ...normal, alignment:style.alignment };
        else if (name === "super" || name === "sub" || name === "nosupersub") style.script = name === "nosupersub" || parameter === 0 ? undefined : name;
        else if (name === "qc" || name === "ql" || name === "qr" || name === "qj" || name === "pard") {
          if (html) { flush(); append(endParagraph(),offset); }
          style.alignment = name === "qc" ? "center" : name === "ql" ? "left" : name === "qr" ? "right" : name === "qj" ? "justify" : undefined;
        }
        else if (name === "f" || name === "deff") {
          if (parameter !== undefined) {
            if (name === "deff") defaultFont = parameter;
            style.font = parameter;
          }
        } else if (name === "fs") {
          if (parameter === undefined || parameter <= 0 || parameter > 32767) throw new UnrtfError("E_PARSE", "Invalid font size", offset);
          style.size = parameter;
        } else if (name === "cf") {
          if (parameter === undefined || !colors.has(parameter)) throw new UnrtfError("E_PARSE", "Undeclared color", offset);
          const color = colors.get(parameter);
          if (color === undefined) delete style.color; else style.color = color;
        } else if (name === "b") style.bold = parameter !== 0;
        else if (name === "i") style.italic = parameter !== 0;
        else if (name === "ul" || name === "ulnone") style.underline = name === "ul" && parameter !== 0;
        else if (name === "strike") style.strike = parameter !== 0;
        else if (name === "trowd") {
          if (row) throw new UnrtfError("E_PARSE", "Nested or unterminated table row", offset);
          if (html) { append(endParagraph() + (table ? "" : "<table><tbody>") + "<tr>",offset); table = true; }
          row = true;
        } else if (name === "cell") {
          if (!row) throw new UnrtfError("E_PARSE", "Cell outside table row", offset);
          if (html) { append(cell ? "</td>" : "<td></td>",offset); cell = false; }
          else append("\t",offset);
        } else if (name === "row") {
          if (!row) throw new UnrtfError("E_PARSE", "Row end outside table", offset);
          if (html) { append((cell ? "</td>" : "") + "</tr>",offset); cell = false; }
          else append("\n",offset);
          row = false;
        }
      }
    }
    flush();
    if (row) throw new UnrtfError("E_PARSE", "Unterminated table row", 0);
    if (html) append(endParagraph() + (table ? "</tbody></table>" : "") + "</body></html>",0);
    return out;
  } catch (error) { failed = true; throw error; }
  finally {
    budget.release('retainedBytes',(out.length + run.length) * 2 + stack.length * 48);
    stack.length = 0; fonts.clear(); colors.clear();
    void extractor.close(failed);
  }
}
