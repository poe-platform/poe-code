import type {AdapterContext, ReaderCapability, WriterCapability} from "./types.js";
import {PandocError} from "./errors.js";
import {jsonReader, jsonWriter} from "./json.js";

// Constructor arities distinguish a list argument from several positional
// arguments. Auxiliary constructors unwrap to Pandoc JSON's tuple shapes.
const arities: Readonly<Record<string, number>> = {
  Pandoc: 2, Meta: 1, RowSpan: 1, ColSpan: 1, RowHeadColumns: 1, MetaMap: 1, MetaList: 1, MetaBool: 1, MetaString: 1, MetaInlines: 1, MetaBlocks: 1,
  Plain: 1, Para: 1, LineBlock: 1, CodeBlock: 2, RawBlock: 2, BlockQuote: 1,
  OrderedList: 2, BulletList: 1, DefinitionList: 1, Header: 3, HorizontalRule: 0,
  Div: 2, Figure: 3, Table: 6, Caption: 2, TableHead: 2, TableBody: 4, TableFoot: 2, Row: 2, Cell: 5,
  Str: 1, Space: 0, SoftBreak: 0, LineBreak: 0, Emph: 1, Strong: 1, Underline: 1,
  Strikeout: 1, Superscript: 1, Subscript: 1, SmallCaps: 1, Quoted: 2, Cite: 2,
  Code: 2, Math: 2, RawInline: 2, Link: 3, Image: 3, Note: 1, Span: 2,
  SingleQuote: 0, DoubleQuote: 0, InlineMath: 0, DisplayMath: 0,
  DefaultStyle: 0, Example: 0, Decimal: 0, LowerRoman: 0, UpperRoman: 0, LowerAlpha: 0, UpperAlpha: 0,
  DefaultDelim: 0, Period: 0, OneParen: 0, TwoParens: 0,
  AlignLeft: 0, AlignRight: 0, AlignCenter: 0, AlignDefault: 0, ColWidthDefault: 0, ColWidth: 1,
  AuthorInText: 0, SuppressAuthor: 0, NormalCitation: 0, Just: 1, Nothing: 0, True: 0, False: 0,
  fromList: 1
};
const tuples = new Set(["Caption", "TableHead", "TableBody", "TableFoot", "Row", "Cell"]);

class NativeParser {
  private cursor = 0;
  private nodes = 0;
  constructor(private readonly source: string, private readonly context: AdapterContext) {}
  fail(message: string): never {throw new PandocError("E_PARSE", this.context.operation ?? "read", message, "native", String(this.cursor));}
  async skip(): Promise<void> {while (" \n\r\t".includes(this.source[this.cursor] ?? "\0")) {this.cursor++; await this.context.cooperate();}}
  async value(depth = 0): Promise<unknown> {
    this.context.bound("depth", depth); this.context.bound("nodes", ++this.nodes);
    this.context.charge("retainedBytes", 32); this.context.charge("references", 1);
    await this.skip(); await this.context.cooperate();
    const ch = this.source[this.cursor++];
    if (ch === '[' || ch === '(') {
      const end = ch === '[' ? ']' : ')', values: unknown[] = [];
      await this.skip();
      if (this.source[this.cursor] !== end) while (true) {
        values.push(await this.value(depth + 1)); await this.skip();
        if (this.source[this.cursor] !== ',') break;
        this.cursor++;
      }
      if (this.source[this.cursor++] !== end) this.fail(`Expected ${end}`);
      return ch === '(' && values.length === 1 ? values[0] : values;
    }
    if (ch === '"') {
      let value = "";
      while (this.cursor < this.source.length) {
        await this.context.cooperate(); let c = this.source[this.cursor++]!;
        if (c === '"') return value;
        if (c === '\\') {
          c = this.source[this.cursor++] ?? "";
          if (c === '&') continue;
          const escape: Record<string, string> = {a: '\x07', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', '\\': '\\', '"': '"', "'": "'"};
          if (Object.hasOwn(escape, c)) c = escape[c]!;
          else if (c >= '0' && c <= '9' || c === 'x' || c === 'o') {
            const radix = c === 'x' ? 16 : c === 'o' ? 8 : 10;
            let digits = radix === 10 ? c : "";
            while (this.cursor < this.source.length && "0123456789abcdef".slice(0, radix).includes(this.source[this.cursor]!.toLowerCase())) {digits += this.source[this.cursor++]; await this.context.cooperate();}
            const code = parseInt(digits, radix);
            if (!Number.isSafeInteger(code) || code > 0x10ffff) this.fail("Invalid character escape");
            c = String.fromCodePoint(code);
          } else this.fail("Unsupported native string escape");
        }
        this.context.charge("retainedBytes", c.length * 2); value += c; this.context.bound("text", value.length);
      }
      return this.fail("Unterminated string");
    }
    if (ch && "-0123456789".includes(ch)) {
      let token = ch;
      while (this.cursor < this.source.length && "0123456789.eE+-".includes(this.source[this.cursor]!)) {token += this.source[this.cursor++]; await this.context.cooperate();}
      const number = Number(token); if (!Number.isFinite(number)) this.fail("Invalid number"); return number;
    }
    let name = ch ?? "";
    while (this.cursor < this.source.length && /[a-zA-Z]/.test(this.source[this.cursor]!)) {name += this.source[this.cursor++]; await this.context.cooperate();}
    if (!Object.hasOwn(arities, name)) return this.fail(`Unknown native constructor: ${name}`);
    if (name === "Meta") {
      await this.skip();
      if (this.source[this.cursor] === '{') {
        this.cursor++; await this.skip();
        if (!this.source.startsWith("unMeta", this.cursor)) return this.fail("Expected unMeta");
        this.cursor += 6; await this.skip();
        if (this.source[this.cursor++] !== '=') return this.fail("Expected metadata assignment");
        const map = await this.value(depth + 1); await this.skip();
        if (this.source[this.cursor++] !== '}') return this.fail("Expected metadata record end");
        return map;
      }
    }
    const args: unknown[] = [];
    for (let i = 0; i < arities[name]!; i++) args.push(await this.value(depth + 1));
    if (name === "True" || name === "False") return name === "True";
    if (name === "Nothing") return null;
    if (["Just", "Meta", "RowSpan", "ColSpan", "RowHeadColumns"].includes(name)) return args[0];
    if (name === "fromList") {
      if (!Array.isArray(args[0])) return this.fail("Expected map entries");
      const map: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
      for (const entry of args[0]) {
        if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== "string" || Object.hasOwn(map, entry[0])) return this.fail("Invalid map entry");
        map[entry[0]] = entry[1];
      }
      return map;
    }
    if (name === "Pandoc") return {"pandoc-api-version": [1, 23, 1, 2], meta: args[0], blocks: args[1]};
    if (tuples.has(name)) return args;
    return args.length ? {t: name, c: args.length === 1 ? args[0] : args} : {t: name};
  }
  async parse(): Promise<unknown> {
    const value = await this.value(); await this.skip();
    if (this.cursor !== this.source.length) this.fail("Unexpected trailing native input");
    return Array.isArray(value) ? {"pandoc-api-version": [1, 23, 1, 2], meta: {}, blocks: value} : value;
  }
}
export const nativeReader: ReaderCapability = {
  format: "native",
  async read(input, context) {
    const root = await new NativeParser(input.text ?? await context.decodeUtf8([input.bytes]), context).parse();
    const text = JSON.stringify(root); context.charge("retainedBytes", text.length * 2);
    return jsonReader.read({...input, text}, context);
  }
};

export const nativeWriter: WriterCapability = {
  format: "native", math: "source",
  async write(document, context) {
    const result = await jsonWriter.write(document, context);
    if (result.kind !== "text") throw new Error("Expected JSON text");
    // The JSON writer supplies canonical enum constructors and validates fields.
    const root = JSON.parse(result.text) as {meta: unknown; blocks: unknown};
    let length = 0;
    const add = (text: string): string => {
      context.checkpoint(text.length + 1); context.charge("retainedBytes", text.length * 2);
      length += text.length; context.bound("outputBytes", length); return text;
    };
    const string = (text: string): string => add('"' + [...text].map(c => {
      const code = c.codePointAt(0)!;
      return c === '"' || c === '\\' ? '\\' + c : code < 32 || code === 127 ? '\\' + code + '\\&' : c;
    }).join("") + '"');
    const tuple = async (values: unknown[]): Promise<string> => add('(') + (await Promise.all(values.map(value => render(value)))).join(add(',')) + add(')');
    const render = async (value: unknown, hint?: string): Promise<string> => {
      await context.cooperate();
      if (value === null) return add('Nothing');
      if (typeof value === "string") return string(value);
      if (typeof value === "boolean") return add(value ? 'True' : 'False');
      if (typeof value === "number") return add(hint === "RowSpan" || hint === "ColSpan" || hint === "RowHeadColumns" ? '(' + hint + ' ' + value + ')' : String(value));
      if (Array.isArray(value)) {
        if (hint === 'attr') return add('(') + string(value[0] as string) + add(',') + await render(value[1]) + add(',') + await render(value[2], 'pairs') + add(')');
        if (hint === 'pair' || hint === 'target' || hint === 'colspec' || hint === 'listattr') return tuple(value);
        if (hint && tuples.has(hint)) {
          const hints: Record<string, string[]> = {Caption: ['maybe', ''], TableHead: ['attr', 'rows'], TableFoot: ['attr', 'rows'], TableBody: ['attr', 'RowHeadColumns', 'rows', 'rows'], Row: ['attr', 'cells'], Cell: ['attr', '', 'RowSpan', 'ColSpan', '']};
          let output = add('(' + hint);
          for (const [i, item] of value.entries()) output += add(' ') + await render(item, hints[hint]![i]);
          return output + add(')');
        }
        if (hint === 'maybe') return add('(Just ') + await render(value) + add(')');
        let output = add('[');
        for (const [i, item] of value.entries()) {if (i) output += add(','); output += await render(item, ({pairs: 'pair', definitions: 'pair', rows: 'Row', cells: 'Cell', bodies: 'TableBody', colspecs: 'colspec'} as Record<string, string>)[hint ?? '']);}
        return output + add(']');
      }
      const node = value as {t?: string; c?: unknown};
      if (!node.t) {
        let output = add('(fromList [');
        for (const [i, [key, item]] of Object.entries(value as Record<string, unknown>).entries()) {if (i) output += add(','); output += add('(') + string(key) + add(',') + await render(item) + add(')');}
        return output + add('])');
      }
      if (!Object.hasOwn(arities, node.t)) throw new PandocError('E_UNSUPPORTED_FEATURE', context.operation ?? 'write', `Unsupported native constructor: ${node.t}`, 'native');
      if (!Object.hasOwn(node, 'c')) return add(node.t);
      const args = arities[node.t] === 1 ? [node.c] : node.c as unknown[];
      const hints: Record<string, string[]> = {Code: ['attr', ''], CodeBlock: ['attr', ''], Header: ['', 'attr', ''], Link: ['attr', '', 'target'], Image: ['attr', '', 'target'], Span: ['attr', ''], Div: ['attr', ''], OrderedList: ['listattr', ''], DefinitionList: ['definitions'], Table: ['attr', 'Caption', 'colspecs', 'TableHead', 'bodies', 'TableFoot'], Figure: ['attr', 'Caption', '']};
      let output = add('(' + node.t);
      for (const [i, item] of args.entries()) output += add(' ') + await render(item, hints[node.t]?.[i]);
      return output + add(')');
    };
    const text = context.standalone ? add('Pandoc (Meta {unMeta = ') + await render(root.meta) + add('}) ') + await render(root.blocks) : await render(root.blocks);
    return {kind: "text", text: text + add('\n')};
  }
};
