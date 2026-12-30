import {retainInput} from "./retained-input.js";
import type {BackedJson} from "./backed-json.js";
import type {PagedStorage} from "@poe-code/safe-fs/storage";
import {BackedText, type TextRange} from "./backed-text.js";
import type {ExecutionContext} from "./execution.js";
import type {InputSource} from "./types.js";
import {templateCase} from "./templates.js";

/** Template source and evaluation continuations reside in caller storage.
 * Names are compared in pieces, including arbitrarily long unknown names. */
export class RetainedTemplate {
  private start = 0;
  private length = 0;
  private window = "";
  private windowStart = -1;
  constructor(private readonly storage: PagedStorage, private readonly context: ExecutionContext) {}
  async acquire(source: InputSource): Promise<void> {
    this.context.charge("includes", 1);
    this.start = this.storage.allocate(0);
    const retained = Number.isFinite(this.context.limits.retainedBytes), references = Number.isFinite(this.context.limits.references) || retained, chunks = "bytes" in source ? [source.bytes] : source.chunks;
    await this.context.decodeUtf8To(references ? retainInput(chunks, this.context, this.storage, ["inputBytes", "resourceBytes"], retained) : chunks, async chunk => {
      if (!this.length) this.start = this.storage.allocate(0);
      const bytes = new Uint8Array(chunk.length * 2), view = new DataView(bytes.buffer);
      for (let i = 0; i < chunk.length; i++) view.setUint16(i * 2, chunk.charCodeAt(i), true);
      await this.storage.append(bytes); this.length += chunk.length;
    }, references ? [] : ["inputBytes", "resourceBytes"], !retained);
    if (retained) this.context.charge("retainedBytes", this.length * 2);
  }
  private async char(position: number): Promise<string> {
    if (position >= this.length) return "";
    if (position < this.windowStart || position >= this.windowStart + this.window.length) {
      this.windowStart = Math.floor(position / 4096) * 4096;
      const bytes = await this.storage.read(this.start + this.windowStart * 2, Math.min(4096, this.length - this.windowStart) * 2);
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length); this.window = "";
      for (let i = 0; i < bytes.length; i += 2) this.window += String.fromCharCode(view.getUint16(i, true));
    }
    return this.window[position - this.windowStart]!;
  }
  private async *slice(start: number, end: number): AsyncGenerator<string> {
    let output = "";
    for (let i = start; i < end; i++) {
      output += await this.char(i);
      if (output.length === 4096) {await this.context.cooperate(output.length); yield output; output = "";}
    }
    if (output) {await this.context.cooperate(output.length); yield output;}
  }
  private async find(start: number, end: number): Promise<number> {
    for (let i = start; i < end; i++) {
      if (await this.char(i) === "$") return i;
      if (i % 4096 === 0) await this.context.cooperate(4096);
    }
    return -1;
  }
  private async afterEndline(position: number): Promise<number> {
    if (await this.char(position) === "\r") position++;
    if (await this.char(position) === "\n") position++;
    return position;
  }
  private async equal(start: number, end: number, value: string): Promise<boolean> {
    if (end - start !== value.length) return false;
    for (let i = 0; i < value.length; i++) if (await this.char(start + i) !== value[i]) return false;
    return true;
  }
  private async prefix(start: number, end: number, value: string): Promise<boolean> {
    return end - start >= value.length && this.equal(start, start + value.length, value);
  }
  private async equalChunks(start: number, end: number, chunks: AsyncIterable<string>): Promise<boolean> {
    const expected = this.slice(start, end)[Symbol.asyncIterator]();
    for await (const chunk of chunks) {
      const next = await expected.next();
      if (next.done || next.value !== chunk) return false;
    }
    return (await expected.next()).done === true;
  }
  private async expression(start: number, end: number): Promise<number> {
    let keyEnd = end, segment = start;
    for (let i = start; i < end; i++) {
      const ch = await this.char(i);
      if (ch === "/") {keyEnd = i; break;}
      if (ch === "." && i > segment) {segment = i + 1; continue;}
      if (!(ch >= "a" && ch <= "z") && !(ch >= "A" && ch <= "Z") && !(ch >= "0" && ch <= "9") && ch !== "_" && ch !== "-") return this.invalidExpression(start, end);
    }
    if (segment === keyEnd) return this.invalidExpression(start, end);
    for (const keyword of ["else", "endif", "endfor", "sep"]) if (await this.equal(start, keyEnd, keyword)) return this.invalidExpression(start, end);
    for (let cursor = keyEnd; cursor < end;) {
      const from = ++cursor;
      while (cursor < end && await this.char(cursor) !== "/") cursor++;
      if (!await this.equal(from, cursor, "uppercase") && !await this.equal(from, cursor, "lowercase")) {
        let pipe = ""; for await (const chunk of this.slice(from, cursor)) pipe += chunk;
        this.context.fail("E_UNSUPPORTED_FEATURE", `Unsupported template pipe: ${pipe}`);
      }
    }
    return keyEnd;
  }
  private async invalidExpression(start: number, end: number): Promise<never> {
    let expression = ""; for await (const chunk of this.slice(start, end)) expression += chunk;
    return this.context.fail("E_UNSUPPORTED_FEATURE", `Unsupported template expression: ${expression}`);
  }
  private async field(variables: BackedJson, node: number, start: number, end: number): Promise<number> {
    const tree = variables, object = await tree.describe(node);
    if (object.kind !== "object") return 0;
    for (let key = node + 32; key < object.end;) {
      await this.context.cooperate();
      const header = await tree.describe(key);
      if (header.end - key - 32 === (end - start) * 2 && await this.equalChunks(start, end, tree.scalarChunks(key))) return header.end;
      key = (await tree.describe(header.end)).end;
    }
    return 0;
  }
  private async pipes(text: BackedText, value: TextRange, start: number, end: number): Promise<TextRange> {
    for (let cursor = start; cursor < end;) {
      const from = ++cursor;
      while (cursor < end && await this.char(cursor) !== "/") cursor++;
      const uppercase = await this.equal(from, cursor, "uppercase"), source = value;
      value = await text.from((async function* () {for await (const chunk of text.unicodeChunks(source)) yield templateCase(chunk, uppercase);})());
      this.context.charge("retainedBytes", value.units * 2);
    }
    return value;
  }
  private async scopedPipes(text: BackedText, value: TextRange, scope: number): Promise<TextRange> {
    if (!scope) return value;
    const bytes = await this.storage.read(scope, 168), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    value = await this.scopedPipes(text, value, view.getFloat64(128, true));
    return this.pipes(text, value, view.getFloat64(112, true), view.getFloat64(120, true));
  }
  private async truthy(tree: BackedJson, node: number): Promise<boolean> {
    const finish = (await tree.describe(node)).end;
    while (node < finish) {
      await this.context.cooperate();
      const header = await tree.describe(node);
      if (header.kind === "object") return true;
      if (header.kind === "array") {node += 32; continue;}
      if (header.kind === "string") {
        if (header.end > node + 32) return true;
      } else {
        const value = await tree.smallText(node, 5);
        if (value !== "null" && value !== "false") return true;
      }
      node = header.end;
    }
    return false;
  }
  private async *stringify(tree: BackedJson, node: number, transform?: (source: AsyncIterable<string>) => AsyncIterable<string>): AsyncGenerator<string> {
    const finish = (await tree.describe(node)).end;
    while (node < finish) {
      await this.context.cooperate();
      const header = await tree.describe(node);
      if (header.kind === "object") {yield "true"; node = header.end; continue;}
      if (header.kind === "array") {node += 32; continue;}
      if (header.kind === "string" && transform) yield* transform(tree.scalarChunks(node));
      else if (header.kind !== "literal" || await tree.smallText(node, 4) !== "null") yield* tree.scalarChunks(node);
      node = header.end;
    }
  }
  async render(text: BackedText, values: Readonly<Record<string, TextRange>>, variables?: BackedJson): Promise<TextRange> {
    const context = this.context;
    return text.from((async function* (this: RetainedTemplate) {
      let cursor = 0, end = this.length, depth = 0, stack = 0, length = 0;
      const append = (units: number) => {length += units; context.bound("outputBytes", length); context.charge("retainedBytes", units * 2);};
      while (true) {
        if (cursor >= end) {
          context.charge("retainedBytes", length * 2);
          if (!stack) break;
          const bytes = await this.storage.read(stack, 168), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
          const item = view.getFloat64(64, true), arrayEnd = view.getFloat64(72, true);
          const childLength = length;
          length += view.getFloat64(80, true); context.bound("outputBytes", length);
          context.charge("retainedBytes", childLength * 2);
          if (view.getFloat64(104, true)) {
            view.setFloat64(104, 0, true); view.setFloat64(80, length, true); await this.storage.write(stack, bytes); length = 0;
            cursor = view.getFloat64(32, true); end = view.getFloat64(40, true); continue;
          }
          if (item && arrayEnd) {
            const next = (await variables!.describe(item)).end;
            if (next < arrayEnd) {
              view.setFloat64(64, next, true); view.setFloat64(80, length, true); await this.storage.write(stack, bytes); length = 0;
              const separator = view.getFloat64(88, true);
              if (separator >= 0) {
                view.setFloat64(104, 1, true); await this.storage.write(stack, bytes);
                cursor = separator; end = view.getFloat64(96, true);
              } else {cursor = view.getFloat64(32, true); end = view.getFloat64(40, true);}
              continue;
            }
          }
          stack = view.getFloat64(0, true); cursor = view.getFloat64(8, true); end = view.getFloat64(16, true); depth = view.getFloat64(24, true);
          continue;
        }
        await context.cooperate();
        const open = await this.find(cursor, end);
        if (open < 0) {append(end - cursor); yield* this.slice(cursor, end); cursor = end; continue;}
        append(open - cursor); yield* this.slice(cursor, open);
        const close = await this.find(open + 1, end);
        if (close < 0) context.fail("E_PARSE", "Unclosed template interpolation");
        const token = open + 1;
        cursor = close + 1;
        if (token === close) {append(1); yield "$"; continue;}
        const loop = await this.prefix(token, close, "for(") && await this.char(close - 1) === ")";
        const condition = await this.prefix(token, close, "if(") && await this.char(close - 1) === ")";
        let value: TextRange | undefined, variable = 0, pipeScope = 0;
        const keyStart = loop ? token + 4 : condition ? token + 3 : token;
        const expressionEnd = loop || condition ? close - 1 : close;
        const keyEnd = await this.expression(keyStart, expressionEnd);
        let fieldStart = keyStart;
        for (let scope = stack; scope;) {
          await context.cooperate();
          const bytes = await this.storage.read(scope, 168), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
          const item = view.getFloat64(64, true);
          const from = view.getFloat64(48, true), to = view.getFloat64(56, true), prefixEnd = keyStart + to - from;
          if ((item || view.getFloat64(160, true)) && !view.getFloat64(104, true)) {
            const boundText = item ? undefined : {first: view.getFloat64(136, true), last: view.getFloat64(144, true), units: view.getFloat64(152, true)};
            if (prefixEnd <= keyEnd && (prefixEnd === keyEnd || await this.char(prefixEnd) === ".") && await this.equalChunks(keyStart, prefixEnd, this.slice(from, to))) {
              variable = item; value = boundText; fieldStart = prefixEnd; pipeScope = scope; break;
            }
            if (await this.prefix(keyStart, keyEnd, "it") && (keyEnd === keyStart + 2 || await this.char(keyStart + 2) === ".")) {
              variable = item; value = boundText; fieldStart = keyStart + 2; pipeScope = scope; break;
            }
          }
          scope = view.getFloat64(0, true);
        }
        if (!variable && !value) for (const key of Object.keys(values)) if (await this.equal(keyStart, keyEnd, key)) {value = values[key]; fieldStart = keyEnd; break;}
        if (!variable && !value && variables) {
          fieldStart = keyStart;
          while (fieldStart < keyEnd && await this.char(fieldStart) !== ".") fieldStart++;
          variable = await this.field(variables, variables.rootPosition, keyStart, fieldStart);
        }
        if (value && fieldStart < keyEnd) value = undefined;
        while (variable && fieldStart < keyEnd) {
          const from = ++fieldStart;
          while (fieldStart < keyEnd && await this.char(fieldStart) !== ".") fieldStart++;
          variable = await this.field(variables!, variable, from, fieldStart);
        }
        if (loop || condition) {
          // Keep multiline state local to this block, including nested loops.
          const bodyStart = await this.afterEndline(cursor), multiline = bodyStart !== cursor;
          cursor = bodyStart;
          let nesting = 1, scan = cursor, alternate = -1, separator = -1, finish = -1, finishEnd = -1;
          while (scan < end) {
            await context.cooperate();
            const a = await this.find(scan, end);
            if (a < 0) break;
            const b = await this.find(a + 1, end);
            if (b < 0) break;
            if (await this.prefix(a + 1, b, "if(") || await this.prefix(a + 1, b, "for(")) nesting++;
            const endif = await this.equal(a + 1, b, "endif"), endfor = await this.equal(a + 1, b, "endfor");
            if ((endif || endfor) && --nesting === 0) {
              if (loop ? !endfor : !endif) context.fail("E_PARSE", "Mismatched template block");
              finish = a; finishEnd = b + 1; break;
            }
            if (nesting === 1 && await this.equal(a + 1, b, "else")) alternate = a;
            if (nesting === 1 && await this.equal(a + 1, b, "sep")) separator = a;
            scan = b + 1;
          }
          if (finish < 0) context.fail("E_PARSE", "Unclosed template block");
          if (multiline) finishEnd = await this.afterEndline(finishEnd);
          const alternateStart = alternate < 0 ? -1 : multiline ? await this.afterEndline(alternate + 6) : alternate + 6;
          const separatorStart = separator < 0 ? -1 : multiline ? await this.afterEndline(separator + 5) : separator + 5;
          if (loop && alternate >= 0) context.fail("E_PARSE", "Unexpected else in template loop");
          const truthy = !loop && (variable ? await this.truthy(variables!, variable) : Boolean(value?.units));
          let item = variable, arrayEnd = 0;
          if (loop && item) {
            const header = await variables!.describe(item);
            if (header.kind === "array") {arrayEnd = header.end; item = header.children ? item + 32 : 0;}
            else if (header.kind === "literal" && await variables!.smallText(item, 4) === "null") item = 0;
          }
          const selectedStart = loop ? item || value ? cursor : -1 : truthy ? cursor : alternateStart;
          const selectedEnd = loop && separator >= 0 ? separator : !loop && truthy && alternate >= 0 ? alternate : finish;
          if (selectedStart >= 0) {
            context.bound("depth", depth + 1);
            // Parent continuation, loop body/binding, separator continuation and inherited pipes.
            const bytes = new Uint8Array(168), view = new DataView(bytes.buffer);
            [stack, finishEnd, end, depth, selectedStart, selectedEnd, keyStart, keyEnd, loop ? item : 0, arrayEnd, length, separatorStart, finish, 0, keyEnd, expressionEnd, pipeScope, value?.first ?? 0, value?.last ?? 0, value?.units ?? 0, loop && value ? 1 : 0].forEach((n, i) => view.setFloat64(i * 8, n, true));
            stack = await this.storage.append(bytes); length = 0; depth++; cursor = selectedStart; end = selectedEnd;
          } else cursor = finishEnd;
        } else {
          if (value || variable) {
            const trim = await this.equal(token, close, "body") && await this.char(cursor) === "\n";
            const transform = async function* (this: RetainedTemplate, source: AsyncIterable<string>) {
              const value = await this.scopedPipes(text, await text.from(source), pipeScope);
              yield* text.chunks(await this.pipes(text, value, keyEnd, expressionEnd));
            }.bind(this);
            const projected = variable ? await text.from(this.stringify(variables!, variable, pipeScope || keyEnd < expressionEnd ? transform : undefined)) : await this.pipes(text, await this.scopedPipes(text, value!, pipeScope), keyEnd, expressionEnd);
            let last = "";
            for await (const chunk of text.chunks(projected)) last = chunk;
            let remaining = projected.units - (trim && last.endsWith("\n") ? 1 : 0);
            append(remaining);
            let indentStart = open;
            while (indentStart > 0 && await this.char(indentStart - 1) === " ") {
              indentStart--;
              if (indentStart % 4096 === 0) await context.cooperate(4096);
            }
            if (indentStart > 0 && await this.char(indentStart - 1) !== "\n") indentStart = open;
            let lineStart = false;
            for await (const chunk of text.chunks(projected)) {
              const part = chunk.slice(0, remaining); remaining -= part.length;
              if (indentStart === open) {yield part; continue;}
              for (let offset = 0; offset < part.length;) {
                if (lineStart && part[offset] !== "\n") {append(open - indentStart); yield* this.slice(indentStart, open);}
                const newline = part.indexOf("\n", offset), end = newline < 0 ? part.length : newline + 1;
                yield part.slice(offset, end);
                lineStart = newline >= 0; offset = end;
              }
            }
          }
        }
      }
    }).call(this));
  }
}
