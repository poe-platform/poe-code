import {retainedTextIdentifier} from "./retained-heading-identifier.js";
import {BackedTextSet} from "./backed-text-set.js";
import {markdownListMarker} from "./markdown-list-marker.js";
import {emitRetainedOutput, reserveRetainedOutput} from "./retained-output-budgets.js";
import {IntegerTable, PagedStorage} from "@poe-code/safe-fs/storage";
import {BackedText, emptyText, type TextRange} from "./backed-text.js";
import type {BackedJson} from "./backed-json.js";
import type {ExecutionContext} from "./execution.js";
import type {ConversionOptions, WorkingStorageOptions} from "./types.js";
import type {FormatSelection} from "./formats.js";
import {readJsonNumber} from "./json-number.js";
import {PandocError} from "./errors.js";

type Job = {projection?: number | undefined; op: string; node: number; path: number; mode?: string | undefined; stage?: number | undefined; cursor?: number | undefined; end?: number | undefined; index?: number | undefined;
  text?: TextRange | undefined; parts?: Job[] | undefined; sep?: string | undefined; previous?: string | undefined; previousMarker?: string | undefined; marker?: string | undefined; choice?: string | undefined;
  next?: string | undefined; digits?: boolean | undefined; start?: boolean | undefined; finish?: boolean | undefined; task?: boolean | undefined; cell?: boolean | undefined; first?: string | undefined; rest?: string | undefined;
  begin?: number | undefined; stop?: number | undefined; width?: number | undefined; lineWidth?: number | undefined; gap?: string | undefined; column?: number | undefined; columns?: number | undefined;
  row?: number | undefined; occupancy?: number | undefined; last?: number | undefined; number?: number | undefined; delimiter?: string | undefined; style?: string | undefined;
  header?: boolean | undefined; rowHeads?: number | undefined};

/** Stored continuations and text ranges keep nesting, output and references out
 * of the resident heap. Reference collision chains retain exact target identity. */
class MarkdownTape {
  readonly text: BackedText;
  private readonly headingIds: BackedTextSet;
  private top = 0;
  // Each native table/text projection has an independent cumulative length.
  // Jobs inherit a pointer to that length; nested projections use another slot.
  private projection = 0;
  private readonly buckets: IntegerTable;
  private firstTarget = 0;
  private lastTarget = 0;
  private targetCount = 0;
  private firstNote = 0;
  private lastNote = 0;
  private noteCount = 0;
  private readonly notes = emptyText();
  constructor(private readonly tree: BackedJson, private readonly storage: PagedStorage,
    private readonly context: ExecutionContext, private readonly options: ConversionOptions, private readonly selection: FormatSelection) {
    this.text = new BackedText(storage, units => context.cooperate(units));
    this.buckets = new IntegerTable(storage);
    this.headingIds = new BackedTextSet(storage, this.text);
  }
  private async headingIdentifier(inlines: number): Promise<TextRange> {
    const text = emptyText(), end = (await this.tree.describe(inlines)).end;
    for (let cursor = inlines + 32; cursor < end;) {
      await this.context.cooperate();
      const node = await this.tree.describe(cursor);
      if (node.kind === "object") {
        const tag = await this.tag(cursor), content = await this.tree.property(cursor, "c");
        if (tag === "Note" || tag === "RawInline") {cursor = node.end; continue;}
        if (["Link", "Image", "Span", "Quoted", "Cite"].includes(tag)) {cursor = await this.at(content!, 1); continue;}
        if (["Str", "Code", "Math", "Space", "SoftBreak", "LineBreak"].includes(tag)) {
          const value = tag === "Str" ? await this.scalar(content!) : tag === "Code" || tag === "Math"
            ? await this.scalar(await this.at(content!, 1)) : await this.literal(" ");
          await this.text.append(text, value); cursor = node.end; continue;
        }
      }
      cursor = node.kind === "object" || node.kind === "array" ? cursor + 32 : node.end;
    }
    return retainedTextIdentifier(this.text, text, this.context);
  }
  private async record(value: unknown): Promise<number> {
    const payload = new TextEncoder().encode(JSON.stringify(value)), bytes = new Uint8Array(8 + payload.length);
    new DataView(bytes.buffer).setFloat64(0, payload.length, true); bytes.set(payload, 8); return this.storage.append(bytes);
  }
  private async read<T>(position: number): Promise<T> {
    const header = await this.storage.read(position, 8), size = new DataView(header.buffer, header.byteOffset, 8).getFloat64(0, true);
    return JSON.parse(new TextDecoder().decode(await this.storage.read(position + 8, size))) as T;
  }
  private async pointer(position: number): Promise<number> {const bytes = await this.storage.read(position, 8); return new DataView(bytes.buffer, bytes.byteOffset, 8).getFloat64(0, true);}
  private async put(position: number, value: number): Promise<void> {const bytes = new Uint8Array(8); new DataView(bytes.buffer).setFloat64(0, value, true); await this.storage.write(position, bytes);}
  private async push(job: Job): Promise<void> {this.top = await this.record({parent: this.top, job: {projection: this.projection, ...job}});}
  private async addProjection(units: number, projection = this.projection): Promise<void> {
    if (!projection || !Number.isFinite(this.context.limits.references) && !Number.isFinite(this.context.limits.retainedBytes)) return;
    const length = await this.pointer(projection) + units;
    this.context.bound("outputBytes", length);
    if (Number.isFinite(this.context.limits.retainedBytes)) this.context.charge("retainedBytes", units * 2);
    this.context.charge("references", 1);
    await this.put(projection, length);
  }
  private async path(parent: number, suffix: string): Promise<number> {return this.record({parent, suffix});}
  private async location(path: number): Promise<string> {
    let result = "";
    while (path) {const part = await this.read<{parent: number; suffix: string}>(path); result = part.suffix + result; path = part.parent; await this.context.cooperate();}
    return result;
  }
  private async loss(path: number, feature: string, table = false, inline = false): Promise<void> {
    const message = table ? feature : `Markdown cannot represent ${feature}`;
    const format = table ? "gfm" : this.selection.descriptor.name;
    if (!this.options.lossy) throw new PandocError(table && !inline ? "E_CAPABILITY" : "E_UNSUPPORTED_FEATURE", "convert", message, format, await this.location(path));
    this.context.report({code: table ? "W_TABLE_LOSS" : "W_RAW_CONTENT", operation: "convert", format,
      location: await this.location(path), message: table ? feature : `Projected ${feature}`});
  }
  private async at(node: number, index: number): Promise<number> {let child = node + 32; for (let i = 0; i < index; i++) child = (await this.tree.describe(child)).end; return child;}
  private async count(node: number): Promise<number> {return (await this.tree.describe(node)).children;}
  private async number(node: number): Promise<number> {return readJsonNumber(this.tree.scalarChunks(node), units => this.context.cooperate(units));}
  private async tag(node: number): Promise<string> {return (await this.tree.smallText((await this.tree.property(node, "t"))!, 32))!;}
  private async scalar(node: number): Promise<TextRange> {return this.text.from(this.tree.scalarChunks(node));}
  private async literal(value: string): Promise<TextRange> {return this.text.from([value]);}
  private reserve(units: number): void {
    if (Number.isFinite(this.context.limits.references) || Number.isFinite(this.context.limits.retainedBytes)) this.context.bound("outputBytes", units);
    if (!this.projection && Number.isFinite(this.context.limits.retainedBytes)) this.context.charge("retainedBytes", units * 2);
  }
  private async join(...values: TextRange[]): Promise<TextRange> {
    this.reserve(values.reduce((length, value) => length + value.units, 0));
    const result = emptyText(); for (const value of values) await this.text.append(result, value); return result;
  }
  private async attrs(node: number, path: number, table = false): Promise<void> {
    if ((await this.tree.describe(node + 32)).end > node + 64 || await this.count(await this.at(node, 1)) || await this.count(await this.at(node, 2)))
      await this.loss(path, table ? "Flattened table attributes" : "attributes", table);
  }
  private async cellAttrs(node: number, path: number): Promise<boolean> {
    let unsupported = (await this.tree.describe(node + 32)).end > node + 64 || !!await this.count(await this.at(node, 1)), header = false;
    for await (const pair of this.tree.children(await this.at(node, 2))) {
      const name = await this.tree.smallText(pair + 32, 5);
      let word = "", trailing = false, invalid = false;
      for await (const chunk of this.tree.scalarChunks(await this.at(pair, 1))) for (const char of chunk) {
        if (!char.trim()) {if (word) trailing = true;}
        else if (trailing || word.length >= 12) invalid = true;
        else word += char;
      }
      if (!invalid && (name === "role" && ["rowheader", "columnheader"].includes(word) || name === "scope" && ["row", "col", "rowgroup", "colgroup"].includes(word.toLowerCase()))) header = true;
      else unsupported = true;
    }
    if (unsupported) await this.loss(path, "Flattened table attributes", true);
    return header;
  }
  private async repeat(char: string, count: number): Promise<TextRange> {
    return this.text.from((async function* () {while (count) {const size = Math.min(4096, count); yield char.repeat(size); count -= size;}})());
  }
  private async inspect(value: TextRange): Promise<{first: string; last: string; run: number; nonspace: boolean; lastBreak: number}> {
    let first = "", last = "", run = 0, max = 0, nonspace = false, index = 0, lastBreak = -1;
    for await (const chunk of this.text.chunks(value)) for (const char of chunk) {
      first ||= char; last = char; if (char !== " ") nonspace = true;
      run = char === "`" ? run + 1 : 0; max = Math.max(max, run);
      if (char === "\n") lastBreak = index;
      index += char.length;
    }
    return {first, last, run: max, nonspace, lastBreak};
  }
  private async escape(value: TextRange, target = false, prose = false, start = true, finish = true, digitsBefore = false, cell = false): Promise<TextRange> {
    this.reserve(value.units * 6);
    let leading = 0, trailing = 0, length = 0, seen = false;
    for await (const chunk of this.text.chunks(value)) for (const c of chunk) {
      const char = cell && "\r\n\t".includes(c) ? " " : c;
      if (!seen && char === " ") leading++; else seen = true;
      length += char.length; if (char !== " ") trailing = length;
    }
    if (!start) leading = 0;
    if (!finish) trailing = length;
    const source = this.text.chunks(value), autolink = this.selection.extensions.autolink_bare_uris, context = this.context;
    return this.text.from((async function* () {
      let output = "", index = 0, previous = "", digits = true;
      for await (const chunk of source) for (let i = 0; i < chunk.length; i++) {
        const original = chunk[i]!, char = cell && "\r\n\t".includes(original) ? " " : original;
        if (prose && char === " " && index >= leading && index < trailing) output += char;
        else if (prose && autolink && (char === "@" || char === "." && previous.toLowerCase() === "www")) output += `\\${char}`;
        else if (prose && "-+.)".includes(char)) output += (start && index === 0 && char !== ")" || (char === "." || char === ")") && (digitsBefore || start && index > 0) && digits) ? `\\${char}` : char;
        else {if (prose && Number.isFinite(context.limits.retainedBytes)) {context.bound("outputBytes", 6); context.charge("retainedBytes", 12);}
          if (char !== "\r") output += char === "\n" ? "&#10;" : char === " " ? "&#32;" : !target && char === "\t" ? "&#9;" : (target ? '\\<>"&' : "\\`*_{}[]<>|!#~&:").includes(char) ? `\\${char}` : char;
        }
        previous = (previous + char).slice(-3); digits &&= char >= "0" && char <= "9"; index++;
        if (output.length >= 4096) {yield output; output = "";}
      }
      if (output) yield output;
    })());
  }
  private async code(value: TextRange, block: boolean, cell = false): Promise<TextRange> {
    const source = this.text.chunks(value);
    return this.text.from((async function* () {
      let cr = false, output = "";
      for await (const chunk of source) for (const char of chunk) {
        if (cr) {output += block ? "\n" : " "; cr = false; if (char === "\n") continue;}
        if (char === "\r") cr = true;
        else output += char === "\n" ? block ? "\n" : " " : cell && char === "|" ? "\\|" : char;
        if (output.length >= 4096) {yield output; output = "";}
      }
      if (cr) output += block ? "\n" : " ";
      if (output) yield output;
    })());
  }
  private async indent(value: TextRange, first: string, rest: string): Promise<TextRange> {
    if (Number.isFinite(this.context.limits.references) || Number.isFinite(this.context.limits.retainedBytes)) {
      let lines = 1; for await (const chunk of this.text.chunks(value)) for (const char of chunk) if (char === "\n") lines++;
      this.reserve(value.units + first.length + (lines - 1) * rest.length);
    }
    const source = this.text.chunks(value);
    return this.text.from((async function* () {
      let initial = true, start = true, output = "";
      for await (const chunk of source) for (const char of chunk) {
        if (start) {output += initial ? first : char === "\n" ? rest.trimEnd() : rest; start = false; initial = false;}
        output += char; if (char === "\n") start = true;
        if (output.length >= 4096) {yield output; output = "";}
      }
      if (start) output += initial ? first : rest.trimEnd();
      if (output) yield output;
    })());
  }
  private async target(node: number, add = false): Promise<number> {
    if (add && (Number.isFinite(this.context.limits.references) || Number.isFinite(this.context.limits.retainedBytes))) {
      const url = await this.scalar(node + 32), title = await this.scalar(await this.at(node, 1));
      this.reserve((url.units + title.units) * 6 + 8);
    }
    let hash = 2166136261;
    for await (const chunk of this.tree.chunks(node)) for (const byte of chunk) hash = Math.imul(hash ^ byte, 16777619) >>> 0;
    const bucket = BigInt(hash), first = Number(await this.buckets.get(bucket) ?? 0n);
    for (let record = first; record; record = await this.pointer(record)) {
      const stored = await this.pointer(record + 16);
      if (await this.tree.equalText(node + 32, stored + 32) && await this.tree.equalText(await this.at(node, 1), await this.at(stored, 1))) {
        if (add) await this.put(record + 24, await this.pointer(record + 24) + 1);
        return record;
      }
    }
    if (!add) return 0;
    if (Number.isFinite(this.context.limits.references)) this.context.charge("references", 1);
    if (Number.isFinite(this.context.limits.retainedBytes)) {
      let units = 7; // Brackets, comma and the two string delimiters.
      for (const value of [await this.scalar(node + 32), await this.scalar(await this.at(node, 1))])
        for await (const chunk of this.text.unicodeChunks(value)) for (const char of chunk) units += JSON.stringify(char).length - 2;
      this.reserve(units);
    }
    const position = this.storage.allocate(40);
    for (const [index, value] of [first, 0, node, 1, ++this.targetCount].entries()) await this.put(position + index * 8, value);
    await this.buckets.set(bucket, BigInt(position));
    if (this.lastTarget) await this.put(this.lastTarget + 8, position); else this.firstTarget = position;
    this.lastTarget = position; return position;
  }
  private list(node: number, path: number, mode: string, extra: Partial<Job> = {}): Job {return {op: "list", node, path, mode, ...extra};}
  private async task(node: number): Promise<boolean | undefined> {
    const attr = node + 32, children = await this.at(node, 1);
    if (await this.count(children) || (await this.tree.describe(attr + 32)).end > attr + 64) return undefined;
    const classes = await this.at(attr, 1), pairs = await this.at(attr, 2);
    if (await this.count(classes) !== 1 || await this.tree.smallText(classes + 32, 16) !== "task-list-marker" || await this.count(pairs) !== 1) return undefined;
    const pair = pairs + 32;
    if (await this.tree.smallText(pair + 32, 7) !== "checked") return undefined;
    const state = await this.tree.smallText(await this.at(pair, 1), 5);
    return state === "true" ? true : state === "false" ? false : undefined;
  }
  async render(): Promise<TextRange> {
    const blocks = (await this.tree.property(this.tree.rootPosition, "blocks"))!, end = (await this.tree.describe(blocks)).end;
    for (let node = blocks; node < end;) {
      const header = await this.tree.describe(node);
      if (header.kind === "object") {
        const tag = await this.tree.property(node, "t"), name = tag === undefined ? undefined : await this.tree.smallText(tag, 5);
        if (name === "Link" || name === "Image") await this.target(await this.at((await this.tree.property(node, "c"))!, 2), true);
      }
      node = header.kind === "object" || header.kind === "array" ? node + 32 : header.end;
      await this.context.cooperate();
    }
    await this.push({op: "notes", node: 0, path: 0, index: 0});
    await this.push(this.list(blocks, await this.path(0, "$.blocks"), "block"));
    let result = emptyText();
    while (this.top) {
      await this.context.cooperate();
      const frame = await this.read<{parent: number; job: Job}>(this.top); this.top = frame.parent; const job = frame.job; this.projection = job.projection ?? 0;
      if (job.op === "notes") {
        if (job.node) {
          if (job.index! > 1) await this.text.append(this.notes, await this.literal("\n\n"));
          await this.text.append(this.notes, await this.indent(result, `[^${job.index}]: `, "    "));
          result = job.text!;
        }
        const note = job.node ? await this.pointer(job.node) : this.firstNote;
        if (note) {
          await this.push({...job, node: note, index: job.index! + 1, text: result});
          await this.push(this.list(await this.pointer(note + 8), await this.pointer(note + 16), "block"));
        } else if (this.firstNote) {
          this.reserve(this.notes.units);
          result = await this.join(result, await this.literal("\n\n"), this.notes);
        }
        continue;
      }
      if (job.op === "projectionAdd") {await this.addProjection(result.units); continue;}
      if (job.op === "empty") {result = emptyText(); continue;}
      if (job.op === "line") {
        if (this.selection.extensions.line_blocks) await this.push({op: "post", node: 0, path: job.path, mode: "indent", first: "| ", rest: "  "});
        await this.push(this.list(job.node, job.path, "inline")); continue;
      }
      if (job.op === "scalar") {result = await this.scalar(job.node); continue;}
      if (job.op === "citation") {
        if (!job.stage) {
          await this.push({...job, stage: 1});
          await this.push(this.list((await this.tree.property(job.node, "citationPrefix"))!, await this.path(job.path, ".citationPrefix"), "inline", {cell: job.cell}));
        } else if (job.stage === 1) {
          await this.push({...job, stage: 2, text: result});
          await this.push(this.list((await this.tree.property(job.node, "citationSuffix"))!, await this.path(job.path, ".citationSuffix"), "inline", {cell: job.cell}));
        } else {
          const mode = await this.tag((await this.tree.property(job.node, "citationMode"))!);
          const key = await this.scalar((await this.tree.property(job.node, "citationId"))!);
          const suffix = result;
          const gap = suffix.units && !",.;:!?".includes((await this.inspect(suffix)).first) ? " " : "";
          result = await this.join(job.text!, await this.literal(job.text!.units ? " " : ""), await this.literal(mode === "SuppressAuthor" ? "-@" : "@"), key,
            mode === "AuthorInText" && suffix.units ? await this.join(await this.literal(" ["), suffix, await this.literal("]")) : await this.join(await this.literal(gap), suffix));
        }
        continue;
      }
      if (job.op === "post") {
        if (job.mode === "surround" && job.rest) await this.addProjection(job.rest.length);
        if (job.mode === "surround") result = await this.join(await this.literal(job.first!), result, await this.literal(job.rest!));
        if (job.mode === "indent") result = result.units || job.first === "> " || job.first === ": " || job.first === "| " ? await this.indent(result, !result.units && job.first === "| " ? "|" : job.first!, job.rest!) : await this.literal(job.first!.trimEnd());
        if (job.mode === "escape") result = await this.escape(result);
        if (job.mode === "trim") {if (Number.isFinite(this.context.limits.retainedBytes)) this.context.charge("retainedBytes", result.units * 2); result = await this.text.trimFinalNewlines(result);}
        continue;
      }
      if (job.op === "parts" || job.op === "list") {
        if (!job.stage) {job.text = emptyText(); job.index = 0; job.cursor = job.begin ?? job.node + 32; job.end = job.op === "parts" ? 0 : job.stop ?? (await this.tree.describe(job.node)).end;}
        else {
          if (job.index) {
            const adjacent = job.previous === job.next && (job.next === "BulletList" || job.next === "OrderedList");
            const gap = job.mode === "block" ? adjacent ? "\n\n<!-- -->\n\n" : job.previous === "Plain" ? "\n" : "\n\n" : job.sep ?? "";
            await this.text.append(job.text!, await this.literal(gap));
          }
          await this.text.append(job.text!, result); job.index!++;
          job.previous = job.next;
        }
        let child: Job | undefined;
        if (job.op === "parts") child = job.parts![job.index!];
        else if (job.cursor! < job.end!) {
          const node = job.cursor!, after = (await this.tree.describe(node)).end;
          child = {op: job.mode!, node, path: await this.path(job.path, `[${job.index}]`), index: job.index, task: job.task && job.index === 0, cell: job.cell, marker: job.marker};
          job.cursor = after;
          if (job.mode === "block" || job.mode === "inline") {
            const tag = await this.tag(node), next = after < job.end! ? await this.tag(after) : "";
            child.previous = job.previous; job.next = tag;
            if (job.mode === "inline") {
              if (child.task && tag === "Str") child.task = after === (await this.tree.describe(job.node)).end || await this.tag(after) === "Space";
              child.start = job.index === 0 || job.previous === "SoftBreak" || job.previous === "LineBreak";
              child.finish = after === job.end || next === "SoftBreak" || next === "LineBreak";
              child.last = after === job.end ? 1 : 0;
              child.digits = job.digits;
              if (["Emph", "Strong", "Strikeout"].includes(tag) && (tag !== "Strikeout" || this.selection.extensions.strikeout)) {
                child.choice = tag === "Strikeout" ? "~" : job.previous === tag ? job.previousMarker === "*" ? "_" : "*" : job.marker === "*" && job.previous !== "Str" && next !== "Str" ? "_" : "*";
                job.previousMarker = child.choice;
              }
              let digits = false;
              if (tag === "Str" && (job.index === 0 || job.digits)) {
                const value = (await this.tree.property(node, "c"))!; digits = (await this.tree.describe(value)).end > value + 32;
                for await (const chunk of this.tree.scalarChunks(value)) for (const char of chunk) if (char < "0" || char > "9") digits = false;
              }
              job.digits = digits;
            }
          }
          if (job.mode === "item") {child.number = job.number; child.delimiter = job.delimiter; child.style = job.style;}
        }
        if (child) {if (job.index && job.sep) await this.addProjection(job.sep.length); job.stage = 1; await this.push(job); await this.push(child);} else {
          result = job.text!;
          this.reserve(result.units);
        }
        continue;
      }
      if (job.op === "markdownTableCaption") {
        if (!job.stage) {
          await this.push({...job, stage: 1, text: result});
          const long = await this.at(job.node, 1), hasLong = await this.count(long);
          await this.push(this.list(hasLong ? long : job.node + 32, job.path, hasLong ? "block" : "inline"));
        } else result = result.units ? await this.join(job.text!, await this.literal("\n\n"), await this.indent(result, ": ", "  ")) : job.text!;
        continue;
      }
      if (job.op === "definition") {
        if (!job.stage) {
          const definitions = await this.at(job.node, 1);
          await this.push({...job, stage: 1, cursor: definitions + 32, end: (await this.tree.describe(definitions)).end, index: 0, text: emptyText()});
          await this.push(this.list(await this.at(job.node, 0), await this.path(job.path, "[0]"), "inline")); continue;
        }
        if (job.stage === 2) await this.text.append(job.text!, await this.literal("\n"));
        await this.text.append(job.text!, result);
        if (job.cursor! < job.end!) {
          const node = job.cursor!, path = await this.path(job.path, `[1][${job.index!++}]`);
          await this.push({...job, stage: 2, cursor: (await this.tree.describe(node)).end});
          await this.push({op: "definitionBody", node, path});
        } else {result = job.text!; this.reserve(result.units);}
        continue;
      }
      if (job.op === "definitionBody") {
        await this.push({op: "post", node: 0, path: job.path, mode: "indent", first: ": ", rest: "  "});
        await this.push(this.list(job.node, job.path, "block")); continue;
      }
      if (job.op === "paragraph") {
        if (!(this.options.wrap === "auto" || this.options.wrap === undefined && this.options.columns !== undefined)) {await this.push(this.list(job.node, job.path, "inline", {task: job.task})); continue;}
        if (!job.stage) {
          if (Number.isFinite(this.context.limits.references)) this.context.charge("references", (await this.count(job.node)) * 3 + 1);
          job.text = emptyText(); job.cursor = job.node + 32; job.end = (await this.tree.describe(job.node)).end; job.lineWidth = 0; job.gap = "";
        }
        else {
          const gap = job.gap && job.lineWidth! > 0 && job.lineWidth! + 1 + result.units > (this.options.columns ?? 72) ? "\n" : job.gap!;
          await this.text.append(job.text!, await this.literal(gap)); await this.text.append(job.text!, result);
          const last = (await this.inspect(result)).lastBreak;
          job.lineWidth = last >= 0 ? result.units - last - 1 : (gap === "\n" ? 0 : job.lineWidth! + gap.length) + result.units;
          job.gap = " ";
        }
        while (job.cursor! < job.end! && ["Space", "SoftBreak"].includes(await this.tag(job.cursor!))) job.cursor = (await this.tree.describe(job.cursor!)).end;
        const begin = job.cursor!;
        while (job.cursor! < job.end! && !["Space", "SoftBreak"].includes(await this.tag(job.cursor!))) job.cursor = (await this.tree.describe(job.cursor!)).end;
        if (begin < job.end!) {job.stage = 1; await this.push(job); await this.push(this.list(job.node, job.path, "inline", {begin, stop: job.cursor, task: job.task && begin === job.node + 32}));}
        else {
          result = job.text!;
          this.reserve(result.units);
        }
        continue;
      }
      if (job.op === "item") {
        const mark = job.number === undefined ? "-" : markdownListMarker(job.number + job.index!, job.style!, job.delimiter!);
        this.reserve(mark.length + 1);
        await this.push({op: "post", node: 0, path: job.path, mode: "indent", first: mark + " ", rest: " ".repeat(mark.length + 1)});
        await this.push(this.list(job.node, job.path, "block", {task: true})); continue;
      }
      if (job.op === "link") {
        const target = await this.at(job.node, 2), reference = await this.target(target);
        if (reference && await this.pointer(reference + 24) > 1) {
          if (Number.isFinite(this.context.limits.retainedBytes)) {
            await this.escape(await this.scalar(target + 32), true);
            const title = await this.scalar(await this.at(target, 1));
            if (title.units) await this.join(await this.literal(' "'), await this.escape(title, true), await this.literal('"'));
          }
          result = await this.join(await this.literal(job.first!), result, await this.literal(`][${await this.pointer(reference + 32)}]`));
        } else {
          const url = await this.escape(await this.scalar(target + 32), true), title = await this.scalar(await this.at(target, 1));
          result = await this.join(await this.literal(job.first!), result, await this.literal("](<"), url, await this.literal(">"), title.units ? await this.join(await this.literal(' "'), await this.escape(title, true), await this.literal('"')) : emptyText(), await this.literal(")"));
        }
        if (job.first === "![" && this.selection.extensions.link_attributes) {
          const attr = job.node + 32, widths = emptyText();
          let unsupported = (await this.tree.describe(attr + 32)).end > attr + 64 || !!await this.count(await this.at(attr, 1));
          for await (const pair of this.tree.children(await this.at(attr, 2))) {
            const dimension = await this.tree.smallText(pair + 32, 6);
            if (dimension !== "width" && dimension !== "height") {unsupported = true; continue;}
            if (widths.units) await this.text.append(widths, await this.literal(" "));
            await this.text.append(widths, await this.join(await this.literal(`${dimension}="`), await this.escape(await this.scalar(await this.at(pair, 1)), true), await this.literal('"')));
          }
          if (unsupported) await this.loss(job.path, "attributes");
          if (widths.units) result = await this.join(result, await this.literal("{"), widths, await this.literal("}"));
        }
        continue;
      }
      if (job.op === "inline" || job.op === "block") {
        const tag = await this.tag(job.node), content = await this.tree.property(job.node, "c"), cp = await this.path(job.path, ".c");
        const child = async (index: number, op: string): Promise<Job> => ({op, node: await this.at(content!, index), path: await this.path(cp, `[${index}]`)});
        if (tag === "Str") {
          if (job.task && this.selection.extensions.task_lists) {
            const mark = await this.tree.smallText(content!, 1);
            if (mark === "☒" || mark === "☐") {result = await this.literal(mark === "☒" ? "[x]" : "[ ]"); continue;}
          }
          const value = await this.scalar(content!);
          if (job.task && this.selection.extensions.task_lists) {
            const marker = await this.tree.smallText(content!, 1);
            if (marker === "☒" || marker === "☐") {result = await this.literal(marker === "☒" ? "[x]" : "[ ]"); continue;}
          }
          if (job.cell) {
            let loss = false; for await (const chunk of this.text.chunks(value)) if ([...chunk].some(char => "\r\n\t".includes(char))) loss = true;
            if (loss) {
              await this.loss(job.path, "Flattened cell text line boundaries", true, true);
              this.reserve(value.units);
            }
          }
          result = await this.escape(value, false, true, job.start, job.finish, job.digits, job.cell); continue;
        }
        if (tag === "LineBreak") {
          if (job.cell && !this.selection.extensions.raw_html) {
            await this.loss(job.path, "Flattened cell line break", true, true);
            result = await this.literal(" ");
          } else result = await this.literal(job.cell ? "<br />" : "\\\n");
          continue;
        }
        if (tag === "Space" || tag === "SoftBreak" || tag === "HorizontalRule") {
          result = await this.literal(tag === "Space" ? job.index === 0 || job.last ? "&#32;" : " " : tag === "SoftBreak" ? job.cell || this.options.wrap === "none" ? " " : "\n" : "---"); continue;
        }
        if (tag === "Code" || tag === "CodeBlock" || tag === "RawInline" && this.selection.extensions.raw_attribute) {
          const attr = content! + 32, original = await this.scalar(await this.at(content!, 1)); let info = emptyText();
          if (tag !== "CodeBlock") {
            if (tag === "Code") await this.attrs(attr, job.path);
            let loss = false; for await (const chunk of this.text.chunks(original)) if (chunk.includes("\r") || chunk.includes("\n")) loss = true;
            if (loss) await this.loss(job.path, "code-span line boundaries");
          } else {
            const classes = await this.at(attr, 1);
            if ((await this.tree.describe(attr + 32)).end > attr + 64 || await this.count(classes) > 1 || await this.count(await this.at(attr, 2))) await this.loss(job.path, "code block attributes");
            if (await this.count(classes)) info = await this.scalar(classes + 32);
            let loss = false; for await (const chunk of this.text.chunks(info)) for (const char of chunk) if ("\r\n` ".includes(char)) loss = true;
            if (loss) await this.loss(job.path, "code language");
          }
          this.reserve(original.units * 2);
          if (job.cell && Number.isFinite(this.context.limits.retainedBytes)) {
            const normalized = await this.code(original, false);
            this.reserve(normalized.units * 2);
          }
          const value = await this.code(original, tag === "CodeBlock", job.cell), details = await this.inspect(value), size = Math.max(tag === "CodeBlock" ? 3 : 1, details.run + 1);
          this.reserve(value.units + size * 2 + (tag === "CodeBlock" ? info.units : 0) + 2);
          if (tag === "CodeBlock") result = await this.join(await this.repeat("`", size), info, await this.literal("\n"), value, await this.literal(details.last === "\n" ? "" : "\n"), await this.repeat("`", size));
          else {const padding = details.first === "`" || details.last === "`" || details.first === " " && details.last === " " && details.nonspace ? " " : ""; result = await this.join(await this.repeat("`", size), await this.literal(padding), value, await this.literal(padding), await this.repeat("`", size), ...(tag === "RawInline" ? [await this.literal("{="), await this.scalar(attr), await this.literal("}")] : []));}
          continue;
        }
        if (tag === "Link" || tag === "Image") {
          if (tag !== "Image" || !this.selection.extensions.link_attributes) await this.attrs(content! + 32, job.path);
          await this.push({op: "link", node: content!, path: cp, first: tag === "Image" ? "![" : "["});
          const inner = await child(1, "inline"); await this.push(this.list(inner.node, inner.path, "inline", {cell: job.cell})); continue;
        }
        if (tag === "Emph" || tag === "Strong" || tag === "Strikeout") {
          if (tag === "Strikeout" && !this.selection.extensions.strikeout) {await this.loss(job.path, "strikeout"); await this.push(this.list(content!, cp, "inline", {cell: job.cell}));}
          else {const delimiter = job.choice!.repeat(tag === "Emph" ? 1 : 2); await this.push({op: "post", node: 0, path: job.path, mode: "surround", first: delimiter, rest: delimiter}); await this.push(this.list(content!, cp, "inline", {marker: job.choice, cell: job.cell}));}
          continue;
        }
        if (tag === "Span") {
          const state = await this.task(content!);
          if (state !== undefined) result = await this.literal(job.task && this.selection.extensions.task_lists ? state ? "[x] " : "[ ] " : state ? "☒ " : "☐ ");
          else {
            if (this.selection.extensions.bracketed_spans) await this.push({op: "span", node: content! + 32, path: job.path});
            else await this.attrs(content! + 32, job.path);
            const inner = await child(1, "inline"); await this.push(this.list(inner.node, inner.path, "inline", {marker: job.marker, cell: job.cell}));
          } continue;
        }
        if (tag === "Quoted") {
          const quote = await this.tag(content! + 32) === "DoubleQuote" ? '"' : "'";
          await this.push({op: "post", node: 0, path: job.path, mode: "surround", first: quote, rest: quote}); const inner = await child(1, "inline"); await this.push(this.list(inner.node, inner.path, "inline", {cell: job.cell})); continue;
        }
        if (tag === "Cite") {
          if (!this.selection.extensions.citations || !await this.count(content! + 32)) {
            if (!this.selection.extensions.citations) await this.loss(job.path, "citations");
            const inner = await child(1, "inline"); await this.push(this.list(inner.node, inner.path, "inline", {cell: job.cell})); continue;
          }
          const citations = content! + 32;
          const mode = await this.tag((await this.tree.property(citations + 32, "citationMode"))!);
          if (mode !== "AuthorInText") await this.push({op: "post", node: 0, path: job.path, mode: "surround", first: "[", rest: "]"});
          await this.push(this.list(citations, await this.path(cp, "[0]"), "citation", {sep: "; ", cell: job.cell})); continue;
        }
        if (tag === "Math" && this.selection.extensions.tex_math_dollars) {
          const delimiter = await this.tag(content! + 32) === "DisplayMath" ? "$$" : "$";
          result = await this.join(await this.literal(delimiter), await this.scalar(await this.at(content!, 1)), await this.literal(delimiter)); continue;
        }
        if (tag === "RawInline" || tag === "Math" || tag === "RawBlock") {
          await this.loss(job.path, tag === "Math" ? "math" : tag === "RawInline" ? "raw inline content" : "raw blocks");
          result = await this.escape(await this.scalar(await this.at(content!, 1)), false, true); continue;
        }
        if (tag === "Note") {
          if (!this.selection.extensions.footnotes) {await this.loss(job.path, "notes"); result = emptyText(); continue;}
          this.context.charge("references", 1);
          // Queue bodies in backing storage so notes do not grow resident memory.
          const note = this.storage.allocate(24);
          await this.put(note + 8, content!); await this.put(note + 16, cp);
          if (this.lastNote) await this.put(this.lastNote, note); else this.firstNote = note;
          this.lastNote = note;
          result = await this.join(await this.literal(`[^${++this.noteCount}]`)); continue;
        }
        if (tag === "Plain" || tag === "Para") {await this.push({op: "paragraph", node: content!, path: cp, task: job.task}); continue;}
        if (tag === "LineBlock") {
          if (!this.selection.extensions.line_blocks) await this.loss(job.path, "LineBlock");
          await this.push(this.list(content!, cp, "line", {sep: this.selection.extensions.line_blocks ? "\n" : "\\\n"})); continue;
        }
        if (tag === "Header") {
          const attr = await this.at(content!, 1);
          if (!this.selection.extensions.header_attributes) await this.attrs(attr, job.path);
          else if (await this.count(await this.at(attr, 2))) await this.loss(job.path, "attributes");
          await this.push({op: "header", node: content!, path: cp}); const inner = await child(2, "inline"); await this.push(this.list(inner.node, inner.path, "inline")); continue;
        }
        if (tag === "Figure") {
          await this.attrs(content! + 32, job.path);
          const body = await this.at(content!, 2), caption = await this.at(await this.at(content!, 1), 1);
          const bp = await this.path(cp, "[2]"), captionPath = await this.path(cp, "[1][1]");
          if (await this.count(body) === 1 && await this.count(caption) === 1 && ["Plain", "Para"].includes(await this.tag(body + 32)) && ["Plain", "Para"].includes(await this.tag(caption + 32))) {
            const inlines = (await this.tree.property(body + 32, "c"))!;
            if (await this.count(inlines) === 1 && await this.tag(inlines + 32) === "Image") {
              const image = (await this.tree.property(inlines + 32, "c"))!;
              if (!this.selection.extensions.link_attributes) await this.attrs(image + 32, await this.path(bp, "[0].c[0]"));
              await this.push({op: "link", node: image, path: await this.path(bp, "[0].c[0].c"), first: "!["});
              await this.push(this.list((await this.tree.property(caption + 32, "c"))!, await this.path(captionPath, "[0].c"), "inline"));
              continue;
            }
          }
          const parts: Job[] = [];
          if (await this.count(body)) parts.push(this.list(body, bp, "block"));
          if (await this.count(caption)) parts.push(this.list(caption, captionPath, "block"));
          await this.push({op: "parts", node: 0, path: cp, sep: "\n\n", parts}); continue;
        }
        if (tag === "Div" || tag === "BlockQuote") {
          if (tag === "Div") await this.attrs(content! + 32, job.path);
          else await this.push({op: "post", node: 0, path: job.path, mode: "indent", first: "> ", rest: "> "});
          const inner = tag === "Div" ? await child(1, "block") : {node: content!, path: cp}; await this.push(this.list(inner.node, inner.path, "block")); continue;
        }
        if (tag === "BulletList" || tag === "OrderedList") {
          const ordered = tag === "OrderedList", items = ordered ? await this.at(content!, 1) : content!;
          let number: number | undefined, delimiter: string | undefined, numberingStyle: string | undefined;
          if (ordered) {
            const spec = content! + 32, style = await this.tag(await this.at(spec, 1)), delim = await this.tag(await this.at(spec, 2));
            if (style === "Example" || !this.selection.extensions.fancy_lists && (!["Decimal", "DefaultStyle"].includes(style) || !["Period", "DefaultDelim", "OneParen"].includes(delim))) await this.loss(job.path, "list numbering style");
            number = await this.number(spec + 32); delimiter = this.selection.extensions.fancy_lists ? delim : delim === "OneParen" ? "OneParen" : "Period";
            numberingStyle = this.selection.extensions.fancy_lists ? style : "Decimal";
          }
          let loose = false; for await (const item of this.tree.children(items)) for await (const block of this.tree.children(item)) if (await this.tag(block) === "Para") loose = true;
          await this.push(this.list(items, await this.path(job.path, ".items"), "item", {number, delimiter, style: numberingStyle, sep: loose ? "\n\n" : "\n"})); continue;
        }
        if (tag === "DefinitionList" && this.selection.extensions.definition_lists) {
          await this.push(this.list(content!, cp, "definition", {sep: "\n\n"})); continue;
        }
        if (tag === "Table") {await this.push({op: "table", node: content!, path: job.path}); continue;}
        await this.loss(job.path, tag);
        if (job.op === "inline") await this.push(this.list(content!, cp, "inline", {cell: job.cell})); else result = emptyText();
        continue;
      }
      if (job.op === "span") {
        const attributes = emptyText(), id = await this.scalar(job.node + 32);
        if (id.units) await this.text.append(attributes, await this.join(await this.literal("#"), id));
        for await (const name of this.tree.children(await this.at(job.node, 1))) {
          await this.text.append(attributes, await this.join(await this.literal(attributes.units ? " ." : "."), await this.scalar(name)));
        }
        for await (const pair of this.tree.children(await this.at(job.node, 2))) {
          const value = await this.scalar(await this.at(pair, 1));
          this.reserve(value.units * 2);
          const source = this.text.chunks(value);
          const escaped = await this.text.from((async function* () {
            for await (const chunk of source) yield chunk.split("\\").join("\\\\").split('"').join('\\"');
          })());
          await this.text.append(attributes, await this.join(await this.literal(attributes.units ? " " : ""), await this.scalar(pair + 32), await this.literal('="'), escaped, await this.literal('"')));
        }
        result = await this.join(await this.literal("["), result, await this.literal("]{"), attributes, await this.literal("}")); continue;
      }
      if (job.op === "header") {
        const suffix = emptyText();
        if (this.selection.extensions.header_attributes) {
          const attr = await this.at(job.node, 1);
          let id = await this.scalar(attr + 32);
          if (this.selection.extensions.auto_identifiers) {
            const base = await this.headingIdentifier(await this.at(job.node, 2));
            let generated = base, suffix = 1;
            while (await this.headingIds.has(generated)) generated = await this.join(await this.text.from(this.text.chunks(base)), await this.literal(`-${suffix++}`));
            const equal = new BackedTextSet(this.storage, this.text);
            await equal.add(generated);
            await this.headingIds.add(id.units ? id : generated);
            if (await equal.has(id)) id = emptyText();
          }
          if (id.units) await this.text.append(suffix, await this.join(await this.literal(" {#"), id));
          const classes = await this.at(attr, 1), end = (await this.tree.describe(classes)).end;
          for (let cursor = classes + 32; cursor < end; cursor = (await this.tree.describe(cursor)).end) {
            await this.text.append(suffix, await this.join(await this.literal(suffix.units ? " ." : " {."), await this.scalar(cursor)));
          }
          if (suffix.units) await this.text.append(suffix, await this.literal("}"));
        }
        result = await this.join(await this.repeat("#", await this.number(job.node + 32)), await this.literal(" "), result, suffix); continue;
      }
      // Table and flattening continuations are handled below.
      result = await this.tableJob(job, result);
    }
    const definitions = emptyText(); let definitionCount = 0;
    for (let record = this.firstTarget; record; record = await this.pointer(record + 8)) if (await this.pointer(record + 24) > 1) {
      const target = await this.pointer(record + 16), title = await this.scalar(await this.at(target, 1));
      if (definitionCount++) await this.text.append(definitions, await this.literal("\n"));
      await this.text.append(definitions, await this.join(await this.literal(`[${await this.pointer(record + 32)}]: <`), await this.escape(await this.scalar(target + 32), true), await this.literal(">"), title.units ? await this.join(await this.literal(' "'), await this.escape(title, true), await this.literal('"')) : emptyText()));
    }
    if (definitionCount) {
      this.reserve(definitions.units);
      result = await this.join(result, await this.literal("\n\n"), definitions);
    }
    if (result.units && (await this.inspect(result)).last !== "\n") result = await this.join(result, await this.literal("\n"));
    return result;
  }
  private async tableEscape(value: TextRange): Promise<TextRange> {
    if (Number.isFinite(this.context.limits.retainedBytes)) this.context.charge("retainedBytes", value.units * 2);
    const source = this.text.unicodeChunks(value), projection = this.projection;
    const context = this.context; let length = projection ? await this.pointer(projection) : 0;
    const result = await this.text.from((async function* () {let output = "";
      for await (const chunk of source) for (const char of chunk) {
        const escaped = "\\`*_{}[]<>|!#".includes(char) ? `\\${char}` : "\n\r\t".includes(char) ? " " : char;
        if (projection && (Number.isFinite(context.limits.references) || Number.isFinite(context.limits.retainedBytes))) {
          length += escaped.length; context.bound("outputBytes", length);
          if (Number.isFinite(context.limits.retainedBytes)) context.charge("retainedBytes", escaped.length * 2);
          context.charge("references", 1);
        }
        output += escaped;
        if (output.length >= 4096) {yield output; output = "";}
      }
      if (output) yield output;
    })());
    if (projection) await this.put(projection, length);
    return result;
  }
  private async tableJob(job: Job, result: TextRange): Promise<TextRange> {
    const part = async (index: number, op: string): Promise<Job> => ({op, node: await this.at(job.node, index), path: await this.path(job.path, `[${index}]`)});
    if (job.op === "savedText") return job.text!;
    if (job.op === "tableEscape") return this.tableEscape(result);
    if (job.op === "table") {
      if (!this.selection.extensions.pipe_tables) throw new PandocError("E_UNSUPPORTED_FEATURE", "convert", "Pipe tables are unavailable", this.selection.descriptor.name, await this.location(job.path));
      const tablePath = await this.path(0, "$.blocks[0]");
      const path = await this.path(tablePath, ".c"), columns = await this.at(job.node, 2), count = await this.count(columns);
      if (!count) throw new PandocError("E_CAPABILITY", "convert", "GFM requires at least one column", "gfm", "$.blocks[0]");
      const element = async (index: number, op: string): Promise<Job> => ({op, node: await this.at(job.node, index), path: await this.path(path, `[${index}]`)});
      if (!job.stage) {
        this.projection = this.storage.allocate(8);
        await this.attrs(job.node + 32, await this.path(path, "[0]"), true);
      }
      const caption = await element(1, "caption"), short = caption.node + 32, long = await this.at(caption.node, 1);
      const hasCaption = await this.count(short) || await this.count(long);
      if (!job.stage) {
        if (hasCaption && !this.selection.extensions.table_captions) await this.loss(caption.path, "Flattened table caption", true);
        await this.push({...job, projection: this.projection, stage: 1});
        if (hasCaption && !this.selection.extensions.table_captions) await this.push({...caption, op: "tableCaption", node: await this.count(long) ? long : short, mode: await this.count(long) ? "fblock" : "finline"});
        else await this.push({op: "empty", node: 0, path});
        return result;
      }
      const captionText = result;
      let index = 0;
      for await (const column of this.tree.children(columns)) {
        if (await this.tag(await this.at(column, 1)) !== "ColWidthDefault") await this.loss(await this.path(path, `[2][${index}][1]`), "Flattened column width", true);
        index++;
      }
      const head = await element(3, "tableHead"), bodies = await element(4, "tableBodies"), foot = await element(5, "tableFoot");
      let headRows = await this.at(head.node, 1), bodyHead = false, headPath = await this.path(head.path, "[1]");
      if (!await this.count(headRows) && await this.count(bodies.node)) {
        const bodyHeaders = await this.at(bodies.node + 32, 2);
        if (await this.count(bodyHeaders)) {
          bodyHead = true;
          for await (const cell of this.tree.children(await this.at(bodyHeaders + 32, 1))) if (await this.number(await this.at(cell, 2)) !== 1) bodyHead = false;
          if (bodyHead) {headRows = bodyHeaders; headPath = await this.path(bodies.path, "[0][2]");}
        }
      }
      await this.attrs(head.node + 32, await this.path(head.path, "[0]"), true);
      if (!bodyHead && await this.count(headRows) !== 1) await this.loss(await this.path(head.path, "[1]"), "Flattened table header to a single row", true);
      if (await this.count(bodies.node) !== 1) await this.loss(bodies.path, "Flattened multiple table bodies", true);
      await this.attrs(foot.node + 32, await this.path(foot.path, "[0]"), true);
      if (await this.count(await this.at(foot.node, 1))) await this.loss(await this.path(foot.path, "[1]"), "Flattened table footer", true);
      index = 0;
      for await (const body of this.tree.children(bodies.node)) {
        const bp = await this.path(bodies.path, `[${index++}]`);
        await this.attrs(body + 32, await this.path(bp, "[0]"), true);
      }
      const rowAttrs = async (rows: number, path: number) => {
        let index = 0; for await (const row of this.tree.children(rows)) await this.attrs(row + 32, await this.path(path, `[${index++}][0]`), true);
      };
      await rowAttrs(await this.at(head.node, 1), await this.path(head.path, "[1]")); index = 0;
      for await (const body of this.tree.children(bodies.node)) {
        const bp = await this.path(bodies.path, `[${index++}]`);
        await rowAttrs(await this.at(body, 2), await this.path(bp, "[2]")); await rowAttrs(await this.at(body, 3), await this.path(bp, "[3]"));
      }
      await rowAttrs(await this.at(foot.node, 1), await this.path(foot.path, "[1]"));
      const captionJob: Job = {op: "savedText", node: 0, path, text: captionText};
      const parts: Job[] = [{...head, node: headRows, path: headPath, stop: bodyHead ? 1 : undefined, columns, width: count}, {...bodies, width: count, start: bodyHead}, {...foot, width: count}];
      if (!this.selection.extensions.table_captions) parts.unshift(captionJob);
      if (hasCaption && this.selection.extensions.table_captions) await this.push({op: "markdownTableCaption", node: caption.node, path: caption.path, projection: 0});
      await this.push({op: "post", node: 0, path, mode: "trim"});
      await this.push({op: "parts", node: 0, path, parts});
      return result;
    }
    if (job.op === "tableCaption") {
      await this.push({op: "post", node: 0, path: job.path, mode: "surround", first: "", rest: "\n\n"});
      await this.push({op: "tableEscape", node: 0, path: job.path}); await this.push(this.list(job.node, job.path, job.mode!, {sep: job.mode === "fblock" ? " " : "", projection: this.storage.allocate(8)})); return result;
    }
    if (job.op === "tableHead") {
      if (!job.stage) {
        const rows = job.node; await this.push({...job, stage: 1});
        this.projection = this.storage.allocate(8);
        if (await this.count(rows)) await this.push({op: "tableRows", node: rows, path: job.path, stop: job.stop, width: job.width});
        else {
          this.context.charge("tableCells", job.width!);
          await this.addProjection(2); result = await this.literal("| ");
          for (let column = 0; column < job.width!; column++) {const separator = column + 1 === job.width ? " |" : " | "; await this.addProjection(separator.length); await this.text.append(result, await this.literal(separator));}
          await this.addProjection(1); await this.text.append(result, await this.literal("\n"));
        }
        return result;
      }
      if (Number.isFinite(this.context.limits.retainedBytes)) this.context.charge("retainedBytes", result.units * 2);
      let headLength = 0;
      headLine: for await (const chunk of this.text.chunks(result)) for (const char of chunk) {headLength += char.length; if (char === "\n") break headLine;}
      await this.addProjection(headLength); await this.addProjection(2);
      let columnIndex = 0;
      for await (const column of this.tree.children(job.columns!)) {
        if (columnIndex++) await this.addProjection(3);
        const tag = await this.tag(column + 32);
        await this.addProjection(tag === "AlignCenter" ? 5 : tag === "AlignDefault" ? 3 : 4);
      }
      await this.addProjection(3); await this.addProjection(result.units - headLength);
      let first = true; const output = emptyText();
      for await (const chunk of this.text.chunks(result)) {
        const split = first ? chunk.indexOf("\n") : -1;
        if (split < 0) await this.text.append(output, await this.literal(chunk));
        else {
          await this.text.append(output, await this.literal(chunk.slice(0, split + 1) + "| ")); first = false; let index = 0;
          for await (const column of this.tree.children(job.columns!)) {
            const tag = await this.tag(column + 32), delimiter = tag === "AlignLeft" ? ":---" : tag === "AlignRight" ? "---:" : tag === "AlignCenter" ? ":---:" : "---";
            await this.text.append(output, await this.literal((index++ ? " | " : "") + delimiter));
          }
          await this.text.append(output, await this.literal(" |\n" + chunk.slice(split + 1)));
        }
      }
      return output;
    }
    if (job.op === "tableBodies") {
      if (!job.stage) {job.text = emptyText(); job.cursor = job.node + 32; job.end = (await this.tree.describe(job.node)).end; job.index = 0;}
      else {await this.text.append(job.text!, result); job.index!++;}
      if (job.cursor! < job.end!) {
        const node = job.cursor!, path = await this.path(job.path, `[${job.index}]`); job.cursor = (await this.tree.describe(node)).end;
        await this.push({...job, stage: 1});
        await this.push({op: "parts", node: 0, path, parts: [
          {op: "tableRows", node: await this.at(node, 2), path: await this.path(path, "[2]"), width: job.width, header: true, begin: job.start && job.index === 0 ? 1 : 0},
          {op: "tableRows", node: await this.at(node, 3), path: await this.path(path, "[3]"), width: job.width, rowHeads: await this.number(await this.at(node, 1))}
        ]});
      } else result = job.text!;
      return result;
    }
    if (job.op === "tableFoot") {await this.push({op: "tableRows", node: await this.at(job.node, 1), path: await this.path(job.path, "[1]"), width: job.width}); return result;}
    if (job.op === "tableRows") {
      if (!job.stage) {job.text = emptyText(); job.cursor = job.node + 32; job.end = (await this.tree.describe(job.node)).end; job.index = 0; job.occupancy = this.storage.allocate(job.width! * 8); if (job.begin && job.cursor < job.end) {job.cursor = (await this.tree.describe(job.cursor)).end; job.index = 1;}}
      else {await this.text.append(job.text!, result); job.index!++;}
      if (job.cursor! < job.end! && (job.stop === undefined || job.index! < job.stop)) {
        const node = job.cursor!, path = await this.path(job.path, `[${job.index}]`); job.cursor = (await this.tree.describe(node)).end;
        await this.push({...job, stage: 1}); await this.push({op: "tableRow", node: await this.at(node, 1), path: await this.path(path, "[1]"), row: job.index, width: job.width, occupancy: job.occupancy, header: job.header, rowHeads: job.rowHeads});
      } else result = job.text!;
      return result;
    }
    if (job.op === "tableRow") {
      if (!job.stage) {await this.addProjection(2); job.text = await this.literal("| "); job.cursor = job.node + 32; job.end = (await this.tree.describe(job.node)).end; job.index = 0; job.column = 0; job.number = 0;}
      const separator = async () => {await this.addProjection(job.column! + 1 === job.width ? 2 : 3); await this.text.append(job.text!, await this.literal(job.column! + 1 === job.width ? " |" : " | ")); job.column!++;};
      if (job.stage) {await this.text.append(job.text!, result); await separator(); job.index!++;}
      if (job.cursor! < job.end!) {
        const node = job.cursor!, path = await this.path(job.path, `[${job.index}]`); job.cursor = (await this.tree.describe(node)).end;
        while (await this.pointer(job.occupancy! + job.number! * 8) > job.row!) {job.number!++; await this.context.cooperate();}
        while (job.column! < job.number!) await separator();
        const rows = await this.number(await this.at(node, 2)), span = await this.number(await this.at(node, 3));
        for (let column = 0; column < span; column++) {await this.put(job.occupancy! + (job.number! + column) * 8, job.row! + rows); await this.context.cooperate();}
        const heading = await this.cellAttrs(node + 32, await this.path(path, "[0]")) || job.header || job.number! < (job.rowHeads ?? 0);
        job.number! += span;
        if (rows !== 1 || span !== 1) await this.loss(path, "Flattened cell span", true);
        if (await this.tag(await this.at(node, 1)) !== "AlignDefault") await this.loss(await this.path(path, "[1]"), "Flattened cell alignment", true);
        const blocks = await this.at(node, 4), bp = await this.path(path, "[4]"), count = await this.count(blocks);
        await this.push({...job, stage: 1});
        if (count > 1 || count === 1 && !["Plain", "Para"].includes(await this.tag(blocks + 32))) {
          await this.loss(bp, "Flattened complex cell blocks", true); await this.push({op: "tableEscape", node: 0, path: bp}); await this.push(this.list(blocks, bp, "fblock", {sep: " ", projection: this.storage.allocate(8)}));
        } else if (count) {
          const inlines = (await this.tree.property(blocks + 32, "c"))!;
          const emphasize = heading && await this.count(inlines) && !(await this.count(inlines) === 1 && await this.tag(inlines + 32) === "Strong");
          await this.push({op: "projectionAdd", node: 0, path: bp});
          if (emphasize) await this.push({op: "post", node: 0, path: bp, mode: "surround", first: "**", rest: "**", projection: 0});
          await this.push(this.list(inlines, await this.path(bp, "[0].c"), "inline", {cell: true, projection: 0, marker: emphasize ? "*" : ""}));
        }
        else await this.push({op: "empty", node: 0, path: bp});
      } else {while (job.column! < job.width!) await separator(); await this.addProjection(1); await this.text.append(job.text!, await this.literal("\n")); result = job.text!;}
      return result;
    }
    if (job.op === "finline" || job.op === "fblock") {
      const tag = await this.tag(job.node), content = await this.tree.property(job.node, "c"), cp = await this.path(job.path, ".c");
      const list = async (index: number | undefined, mode: string, sep = ""): Promise<void> => {
        await this.push(this.list(index === undefined ? content! : await this.at(content!, index), cp, mode, {sep}));
      };
      if (tag === "Str" || ["Code", "Math", "RawInline", "CodeBlock", "RawBlock"].includes(tag)) {
        const value = await this.scalar(tag === "Str" ? content! : await this.at(content!, 1)); await this.addProjection(value.units); return value;
      }
      if (["Space", "SoftBreak", "LineBreak"].includes(tag)) {await this.addProjection(1); return this.literal(" ");}
      if (["Link", "Image", "Span", "Quoted", "Cite"].includes(tag)) await list(1, "finline");
      else if (["Note", "BlockQuote"].includes(tag)) await list(undefined, "fblock", " ");
      else if (["Plain", "Para"].includes(tag)) await list(undefined, "finline");
      else if (tag === "Header") await list(2, "finline");
      else if (tag === "Div") await list(1, "fblock", " ");
      else if (tag === "LineBlock") await list(undefined, "fline", " ");
      else if (tag === "OrderedList" || tag === "BulletList") await list(tag === "OrderedList" ? 1 : undefined, "fitem", " ");
      else if (tag === "DefinitionList") await list(undefined, "fdefinition");
      else if (tag === "HorizontalRule") return emptyText();
      else if (tag === "Figure") {
        const caption = await this.at(content!, 1);
        await this.push({op: "parts", node: 0, path: cp, sep: " ", parts: [this.list(await this.at(caption, 1), cp, "fblock", {sep: " "}), this.list(await this.at(content!, 2), cp, "fblock", {sep: " "})]});
      } else if (tag === "Table") {
        const head = await this.at(content!, 3), bodies = await this.at(content!, 4), foot = await this.at(content!, 5);
        await this.push({op: "parts", node: 0, path: cp, parts: [this.list(await this.at(head, 1), cp, "frow"), this.list(bodies, cp, "fbody"), this.list(await this.at(foot, 1), cp, "frow")]});
      } else if (job.op === "finline") await list(undefined, "finline");
      else return emptyText();
      return result;
    }
    if (job.op === "fline" || job.op === "fitem") {await this.push(this.list(job.node, job.path, job.op === "fline" ? "finline" : "fblock", {sep: job.op === "fline" ? "" : " "})); return result;}
    if (job.op === "frow") {await this.push(this.list(await this.at(job.node, 1), job.path, "fcell")); return result;}
    if (job.op === "fcell") {await this.push({op: "post", node: 0, path: job.path, mode: "surround", first: "", rest: " "}); await this.push(this.list(await this.at(job.node, 4), job.path, "fblock", {sep: " "})); return result;}
    if (job.op === "fbody") {await this.push({op: "parts", node: 0, path: job.path, parts: [this.list(await this.at(job.node, 2), job.path, "frow"), this.list(await this.at(job.node, 3), job.path, "frow")]}); return result;}
    if (job.op === "fdefinition") {
      const term = await part(0, "fline"), definitions = await part(1, "fdefinitions");
      await this.push({op: "parts", node: 0, path: job.path, parts: [term, definitions]}); return result;
    }
    if (job.op === "fdefinitions") {await this.push(this.list(job.node, job.path, "fdefinitionBody")); return result;}
    if (job.op === "fdefinitionBody") {await this.addProjection(1); await this.push({op: "post", node: 0, path: job.path, mode: "surround", first: " ", rest: ""}); await this.push(this.list(job.node, job.path, "fblock", {sep: " "})); return result;}
    throw new Error(`Unknown retained Markdown job: ${job.op}`);
  }
}

export async function writeRetainedMarkdown(tree: BackedJson, context: ExecutionContext, working: WorkingStorageOptions, options: ConversionOptions, selection: FormatSelection): Promise<void> {
  const storage = new PagedStorage({fs: working.fs, cwd: working.directory, env: {}, signal: context.signal ?? new AbortController().signal}, working.cacheBytes === undefined ? undefined : working.cacheBytes / 16384);
  const release = context.onClose(() => storage.close()); let failure: {reason: unknown} | undefined;
  try {
    const writer = new MarkdownTape(tree, storage, context, options, selection), result = await writer.render();
    const diagnostics = context.snapshotDiagnostics();
    if (options.failIfWarnings && diagnostics.length) {const first = diagnostics[0]!; throw new PandocError("E_WARNINGS", "convert", `Warnings rejected: ${first.code}: ${first.message}`, first.format, first.location);}
    await reserveRetainedOutput(() => writer.text.unicodeChunks(result), context, options.eol);
    const chunks = async function* () {
      const encoder = new TextEncoder();
      for await (const part of writer.text.unicodeChunks(result)) yield encoder.encode(options.eol === "crlf" ? part.split("\n").join("\r\n") : part);
    };
    if (Number.isFinite(context.limits.outputBytes) && !Number.isFinite(context.limits.references) && !Number.isFinite(context.limits.retainedBytes)) {let length = 0; for await (const bytes of chunks()) {length += bytes.length; context.bound("outputBytes", length);}}
    await emitRetainedOutput(chunks(), context);
  } catch (reason) {failure = {reason};}
  try {await storage.close();} catch (reason) {failure ??= {reason};} finally {release();}
  if (failure) throw failure.reason;
}
