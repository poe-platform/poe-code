import { Budget, UnrtfError } from './contracts.js';
import type { RtfEvent } from './extract.js';
import { personalities } from './personalities.js';
import type { UnrtfRenderOptions } from './render.js';

interface Attribute { kind:string; name:string; value:string }
const controls:Readonly<Record<string,string>> = {b:'bold',i:'italic',ul:'underline',strike:'strikethru'};
const alignmentControls:Readonly<Record<string,string>> = {qc:'center',ql:'align_left',qr:'align_right',qj:'justify'};

/** One GNU template interpreter for streaming commands and synchronous shell evaluation. */
export class PersonalityRenderer {
  private readonly personality:Readonly<Record<string,string>>;
  private readonly fonts = new Map<number,string>();
  private readonly colors = new Map<number,string | undefined>();
  private readonly stack:Attribute[][] = [];
  private active:Attribute[] = [];
  private alignment:string | undefined;
  private aligned = false;
  private readonly alignments:(string | undefined)[] = [];
  private defaultFont:number | undefined;
  private started = false;
  private body = false;
  private styled = false;
  private table = false;
  private row = false;
  private cell = false;
  private output = '';
  private column = 0;
  private retainedOutput = 0;
  private retainedDeclarations = 0;

  constructor(private readonly options:UnrtfRenderOptions, private readonly budget:Budget) {
    this.personality = options.personality ?? (Object.hasOwn(personalities,options.format) ? personalities[options.format] : undefined)!;
    if (!this.personality) throw new UnrtfError('E_PROFILE','Unsupported output personality',0);
  }

  private append(text:string, offset:number):void {
    this.budget.charge('work',text.length,offset);
    let bytes = 0;
    for (const char of text) {
      const code = char.codePointAt(0)!;
      bytes += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
    }
    this.budget.charge('outputBytes',bytes,offset);
    const retained = text.length * 2 + bytes;
    this.budget.charge('retainedBytes',retained,offset);
    this.retainedOutput += retained;
    this.output += text;
  }

  private alias(char:string):string {
    const code = char.codePointAt(0)!;
    const alias = this.personality['<U'+code.toString(16).toUpperCase()+'>'] ?? this.personality[String(code)];
    if (alias !== undefined) return alias;
    if (this.options.format === 'rtf') {
      if (char === '\\' || char === '{' || char === '}') return '\\'+char;
      if (code > 0x7f) {
        const template = this.personality.unisymbol_print ?? personalities.rtf!.unisymbol_print!;
        let escaped = '';
        // RTF encodes each UTF-16 unit as a signed 16-bit value with one fallback.
        for (let i = 0; i < char.length; i++) {
          const unit = char.charCodeAt(i);
          escaped += template.replace('%',String(unit > 0x7fff ? unit - 0x10000 : unit));
        }
        return escaped;
      }
    }
    return char;
  }

  private template(name:string, offset:number, value = ''):void {
    const text = this.personality[name] ?? '';
    // Substitute only the template placeholder; metadata never supplies markup.
    for (let i = 0; i < text.length; i++) {
      const char = text[i]!;
      if (char === '\\' && text[i+1] === '%') { this.append('%',offset); i++; }
      else if (char === '%') {
        for (const part of value) {
          if (this.options.format === 'rtf' && name === 'fonttable_fontname' && (part === ';' || part.charCodeAt(0) < 32))
            this.append('\\u'+part.charCodeAt(0)+"\\'3f",offset);
          else this.append(this.alias(part),offset);
        }
      } else this.append(char,offset);
    }
  }

  private endStyles(offset:number):void {
    if (!this.styled) return;
    for (let i = this.active.length - 1; i >= 0; i--) this.template(this.active[i]!.name+'_end',offset);
    this.styled = false;
  }

  private endAlignment(offset:number):void {
    if (this.aligned) this.template(this.alignment+'_end',offset);
    this.aligned = false;
  }

  private beginBody(offset:number):void {
    if (this.body) return;
    if (this.fonts.size && this.personality.fonttable_begin !== undefined) {
      this.template('fonttable_begin',offset);
      for (const [id,name] of this.fonts) {
        this.template('fonttable_fontnr',offset,String(id));
        this.template('fonttable_fontname',offset,name);
      }
      this.template('fonttable_end',offset);
    }
    if (!this.options.inline) { this.template('header_end',offset); this.template('body_begin',offset); }
    this.body = true;
  }

  private beginStyles(offset:number):void {
    if (this.styled || this.table && !this.cell || !this.body && !this.alignment && !this.active.length) return;
    if (this.alignment || this.active.length) this.beginBody(offset);
    if (this.alignment && !this.aligned) { this.template(this.alignment+'_begin',offset); this.aligned = true; }
    for (const attr of this.active) this.template(attr.name+'_begin',offset,attr.value);
    this.styled = true;
  }

  private setStyle(kind:string, name:string | undefined, value:string, offset:number):void {
    const prior = this.active.find(attr => attr.kind === kind);
    if (prior?.name === name && prior?.value === value) return;
    if (!prior && name !== undefined) {
      this.active.push({kind,name,value});
      if (this.styled) this.template(name+'_begin',offset,value);
      else this.beginStyles(offset);
      return;
    }
    this.endStyles(offset);
    this.active = this.active.filter(attr => attr.kind !== kind);
    if (name !== undefined) this.active.push({kind,name,value});
    this.beginStyles(offset);
  }

  render(event:RtfEvent | null):string {
    const offset = event?.offset ?? 0;
    try {
      this.budget.charge('work',1,offset);
      if (!event) {
        if (this.row) throw new UnrtfError('E_PARSE','Unterminated table row',offset);
        this.endStyles(offset); this.endAlignment(offset);
        if (this.table) this.template('table_end',offset);
        if (this.started) this.beginBody(offset);
        if (this.started && !this.options.inline) { this.template('body_end',offset); this.template('document_end',offset); }
        return this.output;
      }
      if (!this.started) {
        if (!this.options.inline) { this.template('document_begin',offset); this.template('header_begin',offset); this.template('utf8_encoding',offset); }
        if (!this.options.quiet) {
          this.template('comment_begin',offset);
          this.append(' Translation from RTF performed by UnRTF, version 0.21.10 ',offset);
          this.template('comment_end',offset);
        }
        this.started = true;
      }
      if (event.kind === 'open') {
        this.budget.charge('retainedBytes',512,offset);
        this.stack.push([...this.active]); this.alignments.push(this.alignment);
      } else if (event.kind === 'close') {
        this.endStyles(offset);
        this.active = this.stack.pop()!;
        const alignment = this.alignments.pop();
        if (alignment !== this.alignment) { this.endAlignment(offset); this.alignment = alignment; }
        this.budget.release('retainedBytes',512);
        if (this.stack.length) this.beginStyles(offset);
      } else if (event.kind === 'font' || event.kind === 'color') {
        const present = event.kind === 'font' ? this.fonts.has(event.font.id) : this.colors.has(event.index);
        if (!present) { this.budget.charge('retainedBytes',32,offset); this.retainedDeclarations += 32; }
        if (event.kind === 'font') this.fonts.set(event.font.id,event.font.name);
        else this.colors.set(event.index,event.rgb);
      } else if (event.kind === 'metadata') {
        if (this.options.inline) return this.output;
        const name = 'document_'+event.name;
        if (this.personality[name+'_begin'] !== undefined) {
          this.template(name+'_begin',offset);
          for (const char of event.text) this.append(this.alias(char),offset);
          this.template(name+'_end',offset);
        } else if (this.options.format === 'html') {
          this.append('<meta name="rtf-'+event.name+'" content="',offset);
          for (const char of event.text) this.append(this.alias(char),offset);
          this.append('">\n',offset);
        } else {
          // Preserve metadata without inserting untrusted values into comments.
          for (const char of event.name.toUpperCase()+': '+event.text) this.append(this.alias(char),offset);
          this.template('line_break',offset);
        }
      } else if (event.kind === 'picture' && this.options.writePicture) {
        this.beginBody(offset);
        if (this.table && !this.row) { this.template('table_end',offset); this.table = false; }
        if (this.row && !this.cell) { this.template('table_cell_begin',offset); this.cell = true; }
        this.beginStyles(offset);
        this.template('imagelink_begin',offset); this.append(event.name,offset); this.template('imagelink_end',offset);
      } else if (event.kind === 'text') {
        this.beginBody(offset);
        if (this.table && !this.row) { this.template('table_end',offset); this.table = false; }
        if (this.row && !this.cell) { this.template('table_cell_begin',offset); this.cell = true; }
        const font = this.defaultFont === undefined ? undefined : this.fonts.get(this.defaultFont);
        if (font !== undefined && !this.active.some(attr => attr.kind === 'font')) this.setStyle('font','font',this.options.format === 'rtf' ? String(this.defaultFont) : font,offset);
        this.beginStyles(offset);
        for (const char of event.text) {
          if (char === '\n') {
            if (event.boundary === 'par') { this.endStyles(offset); this.endAlignment(offset); }
            this.template('line_break',offset);
            this.column = 0;
          } else if (char === '\t' && this.options.format === 'html') {
            // GNU tab stops count text, not the markup emitted for it.
            const spaces = 8 - this.column % 8;
            for (let i = 0; i < spaces; i++) this.template('forced_space',offset);
            this.append('\n',offset);
            this.column += spaces;
          } else {
            this.append(this.options.noremap ? char : this.alias(char),offset);
            this.column++;
          }
        }
      } else if (event.kind === 'control') {
        const {name,parameter} = event;
        const emphasis = controls[name];
        if (alignmentControls[name] || name === 'pard') {
          this.endStyles(offset); this.endAlignment(offset);
          this.alignment = alignmentControls[name];
          this.beginStyles(offset);
        } else if (name === 'super' || name === 'sub' || name === 'nosupersub') {
          this.setStyle('script',name === 'nosupersub' || parameter === 0 ? undefined : name === 'super' ? 'superscript' : 'subscript','',offset);
        } else if (emphasis || name === 'ulnone') {
          const kind = emphasis ?? 'underline';
          this.setStyle(kind,parameter === 0 || name === 'ulnone' ? undefined : kind,'',offset);
        } else if (name === 'plain') {
          this.endStyles(offset); this.active = [];
        } else if (name === 'deff') this.defaultFont = parameter;
        else if (name === 'f') this.setStyle('font','font',this.options.format === 'rtf' ? String(parameter) : this.fonts.get(parameter!)!,offset);
        else if (name === 'fs') {
          if (parameter === undefined || parameter <= 0 || parameter > 32767) throw new UnrtfError('E_PARSE','Invalid font size',offset);
          const points = parameter / 2;
          let size = 'fontsize'+points;
          if (this.personality[size+'_begin'] === undefined) {
            if (this.personality.fontsize_begin !== undefined) size = 'fontsize';
            else {
              const sizes = [8,10,12,14,18,24,36,48];
              const boundaries = [9,11,13,16,21,30,42,Infinity];
              size = 'fontsize'+sizes[boundaries.findIndex(boundary => points < boundary)];
            }
          }
          this.setStyle('fontsize',size,String(points),offset);
        } else if (name === 'cf' || name === 'cb' || name === 'highlight') {
          if (name !== 'cf' && this.options.simple) return this.output;
          if (parameter === undefined || !this.colors.has(parameter)) throw new UnrtfError('E_PARSE','Undeclared color',offset);
          const color = this.colors.get(parameter);
          const kind = name === 'cf' ? 'foreground' : 'background';
          this.setStyle(kind,color === undefined ? undefined : kind,color ?? '',offset);
        } else if (name === 'trowd') {
          if (this.row) throw new UnrtfError('E_PARSE','Nested or unterminated table row',offset);
          this.endStyles(offset); this.endAlignment(offset); this.beginBody(offset);
          if (!this.table) this.template('table_begin',offset);
          this.template('table_row_begin',offset);
          this.table = true; this.row = true;
        } else if (name === 'cell' || name === 'row') {
          if (!this.row) throw new UnrtfError('E_PARSE','Table boundary outside table row',offset);
          this.endStyles(offset); this.endAlignment(offset);
          if (this.cell || name === 'cell') {
            if (!this.cell) this.template('table_cell_begin',offset);
            this.template('table_cell_end',offset); this.cell = false;
          }
          if (name === 'row') { this.template('table_row_end',offset); this.row = false; }
        }
      }
      return this.output;
    } finally {
      this.output = '';
      this.budget.release('retainedBytes',this.retainedOutput); this.retainedOutput = 0;
    }
  }

  close():void {
    this.budget.release('retainedBytes',this.stack.length * 512 + this.retainedDeclarations);
    this.retainedDeclarations = 0;
    this.alignments.length = 0;
    this.stack.length = 0; this.active = []; this.fonts.clear(); this.colors.clear();
  }
}
