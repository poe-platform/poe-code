import {htmlImageWidth} from "./html-image-width.js";
import {htmlMath} from "./html-math.js";
import {codeLanguage, highlightCode, highlightStylesheet} from "./html-highlight.js";
import type {RetainedDocumentSidecars} from "./retained-json.js";
import {emitRetainedOutput, reserveRetainedOutput} from "./retained-output-budgets.js";
import type {RetainedOptions} from "./retained-options.js";
import {IntegerTable, PagedStorage} from "@poe-code/safe-fs/storage";
import {BackedText, emptyText, type TextRange} from "./backed-text.js";
import {BackedTextSet} from "./backed-text-set.js";
import {BackedJson} from "./backed-json.js";
import type {ExecutionContext} from "./execution.js";
import type {ConversionOptions, WorkingStorageOptions} from "./types.js";
import {readJsonNumber} from "./json-number.js";
import {htmlTablePercent} from "./tables.js";
import {PandocError} from "./errors.js";

type Job = {
  op: string; node: number; path: number; mode?: string; cursor?: number; index?: number;
  value?: string; columns?: number; columnCount?: number; explicitWidths?: boolean; occupancy?: number; column?: number;
  last?: boolean; start?: number; row?: number; rowHeads?: number; header?: boolean;
};
type HtmlResource = (node: number) => Promise<AsyncIterable<Uint8Array> | undefined>;
type Section = {node: number; id: TextRange; number: string};
type Note = {node: number; path: number; id: TextRange; ref: TextRange};
const formatting: Record<string, string> = {Emph: "em", Underline: "u", Strong: "strong", Strikeout: "del", Superscript: "sup", Subscript: "sub", SmallCaps: "span"};
const alignment: Record<string, string> = {AlignLeft: "left", AlignRight: "right", AlignCenter: "center", AlignDefault: ""};

/** Writer continuations, identifiers, notes and output all use caller storage. */
class HtmlTape {
  readonly text: BackedText;
  private output = emptyText();
  private extractingText = false;
  private top = 0;
  private current: Job | undefined;
  private readonly reserved: BackedTextSet;
  private readonly headings: BackedTextSet;
  private readonly sectionByNode: IntegerTable;
  private readonly sections: IntegerTable;
  private readonly notes: IntegerTable;
  private sectionCount = 0;
  private noteCount = 0;
  private codeCount = 0;
  private highlighted = false;
  private readonly counters = [0, 0, 0, 0, 0, 0];
  constructor(private readonly tree: BackedJson, private readonly storage: PagedStorage,
    private readonly context: ExecutionContext, private readonly options: ConversionOptions, private readonly resource?: HtmlResource, private readonly sidecars?: RetainedDocumentSidecars) {
    this.text = new BackedText(storage, units => context.cooperate(units));
    this.reserved = new BackedTextSet(storage, this.text); this.headings = new BackedTextSet(storage, this.text);
    this.sectionByNode = new IntegerTable(storage); this.sections = new IntegerTable(storage); this.notes = new IntegerTable(storage);
  }
  private async embeddedUrl(source: AsyncIterable<Uint8Array>): Promise<TextRange> {
    const context = this.context;
    return this.text.from((async function* () {
      const prefix: number[] = []; let raw = "", header = false;
      const mime = () => prefix[0] === 137 && prefix[1] === 80 ? "image/png" : prefix[0] === 255 && prefix[1] === 216 ? "image/jpeg" : prefix[0] === 71 && prefix[1] === 73 ? "image/gif" : "application/octet-stream";
      for await (const bytes of source) {
        await context.cooperate(bytes.length);
        for (const byte of bytes) {
          if (prefix.length < 2) prefix.push(byte);
          raw += String.fromCharCode(byte);
          if (!header && prefix.length === 2) {yield "data:" + mime() + ";base64,"; header = true;}
          if (raw.length === 12288) {yield btoa(raw); raw = "";}
        }
      }
      if (!header) yield "data:" + mime() + ";base64,";
      if (raw) yield btoa(raw);
    })());
  }
  private async record(value: unknown): Promise<number> {
    const payload = new TextEncoder().encode(JSON.stringify(value)), bytes = new Uint8Array(8 + payload.length);
    new DataView(bytes.buffer).setFloat64(0, payload.length, true); bytes.set(payload, 8);
    return this.storage.append(bytes);
  }
  private async read<T>(position: number): Promise<T> {
    const bytes = await this.storage.read(position, 8), length = new DataView(bytes.buffer, bytes.byteOffset, 8).getFloat64(0, true);
    return JSON.parse(new TextDecoder().decode(await this.storage.read(position + 8, length))) as T;
  }
  private async push(job: Job): Promise<void> {
    // Only suspended jobs need a tape record; execute the next job directly.
    if (this.current) this.top = await this.record({parent: this.top, job: this.current});
    this.current = job;
  }
  private async sequence(...jobs: Job[]): Promise<void> {for (let i = jobs.length - 1; i >= 0; i--) await this.push(jobs[i]!);}
  private list(node: number, path: number, mode: string, extra: Partial<Job> = {}): Job {return {op: "list", node, path, mode, ...extra};}
  private literal(value: string): Job {return {op: "literal", node: 0, path: 0, value};}
  private async path(parent: number, suffix: string): Promise<number> {return this.record({parent, suffix});}
  private async location(path: number): Promise<string | undefined> {
    if (!path) return undefined;
    let result = "";
    while (path) {const value = await this.read<{parent: number; suffix: string}>(path); result = value.suffix + result; path = value.parent; await this.context.cooperate();}
    return result;
  }
  private async fail(message: string, path = 0, code: "E_CAPABILITY" | "E_OPTION" = "E_CAPABILITY"): Promise<never> {
    throw new PandocError(code, "convert", message, "html5", await this.location(path));
  }
  private async at(node: number, index: number): Promise<number> {
    let child = node + 32;
    for (let i = 0; i < index; i++) {child = (await this.tree.describe(child)).end; await this.context.cooperate();}
    return child;
  }
  private async count(node: number): Promise<number> {return (await this.tree.describe(node)).children;}
  private async scalar(node: number): Promise<TextRange> {return this.text.from(this.tree.scalarChunks(node));}
  private async tag(node: number): Promise<string> {return (await this.tree.smallText((await this.tree.property(node, "t"))!, 32))!;}
  private async number(node: number): Promise<number> {return readJsonNumber(this.tree.scalarChunks(node), units => this.context.cooperate(units));}
  private async add(value: string | TextRange): Promise<void> {
    if (!this.extractingText && (Number.isFinite(this.context.limits.references) || Number.isFinite(this.context.limits.retainedBytes))) {
      this.context.bound("outputBytes", this.output.units + (typeof value === "string" ? value.length : value.units));
      if (Number.isFinite(this.context.limits.retainedBytes)) this.context.charge("retainedBytes", (typeof value === "string" ? value.length : value.units) * 2);
      this.context.charge("references", 1);
    }
    await this.text.append(this.output, await this.text.from(typeof value === "string" ? [value] : this.text.chunks(value)));
  }
  private async map(value: TextRange, change: (char: string) => string): Promise<TextRange> {
    const source = this.text.unicodeChunks(value);
    return this.text.from((async function* () {
      let output = "";
      for await (const chunk of source) for (const char of chunk) {
        output += change(char);
        if (output.length >= 4096) {yield output; output = "";}
      }
      if (output) yield output;
    })());
  }
  private async escape(value: string | TextRange | number, attribute = false, code = false): Promise<void> {
    const chunks = typeof value === "number" ? this.tree.scalarChunks(value) : typeof value === "string" ? [value] : this.text.chunks(value);
    const escape = (char: string) => {
      if (char === "\0") throw new PandocError("E_CAPABILITY", "convert", "NUL cannot be represented in HTML", "html5");
      if (this.options.ascii && char.codePointAt(0)! > 127) return `&#${char.codePointAt(0)};`;
      return char === "&" ? "&amp;" : char === "<" ? "&lt;" : char === ">" ? "&gt;" : char === "\r" ? "&#13;" : (attribute || code) && char === '"' ? "&quot;" : code && char === "'" ? "&#39;" : char;
    };
    const size = Number.isFinite(this.context.limits.references) || Number.isFinite(this.context.limits.retainedBytes) ? 256 : 4096;
    let fragment = "", pending = "";
    for await (const chunk of chunks) {
      const text = pending + chunk, last = text.charCodeAt(text.length - 1);
      const end = last >= 0xd800 && last <= 0xdbff ? text.length - 1 : text.length;
      pending = text.slice(end);
      for (const char of text.slice(0, end)) {
        fragment += escape(char);
        if (fragment.length >= size) {await this.add(fragment); fragment = "";}
      }
    }
    if (pending) fragment += escape(pending);
    if (fragment) await this.add(fragment);
  }
  private async attribute(key: string | TextRange, value: string | TextRange): Promise<void> {
    const prefix = await this.text.from([" "]);
    await this.text.append(prefix, await this.text.from(typeof key === "string" ? [key] : this.text.chunks(key)));
    await this.text.append(prefix, await this.text.from(['="']));
    await this.add(prefix); await this.escape(value, true); await this.add('"');
  }
  private async matches(node: number, value: string): Promise<boolean> {return await this.tree.smallText(node, value.length) === value;}
  private async includes(node: number, value: string): Promise<boolean> {
    for await (const child of this.tree.children(node)) if (await this.matches(child, value)) return true;
    return false;
  }
  private async language(attrs: number): Promise<string | undefined> {
    if (this.options.highlightStyle === "none") return undefined;
    for await (const child of this.tree.children(await this.at(attrs, 1))) {
      const name = await this.tree.smallText(child, 64), language = name === undefined ? undefined : codeLanguage([name]);
      if (language) return language;
    }
    return undefined;
  }
  private async attrs(node: number, id?: TextRange, codeClass?: string, image = false, codeBlock = false, omitClass?: string): Promise<void> {
    id ??= await this.scalar(await this.at(node, 0));
    if (id.units) await this.attribute("id", id);
    const classes = await this.at(node, 1), entries = await this.at(node, 2);
    if (codeClass) await this.attribute("class", codeClass);
    else if (await this.count(classes)) {
      const value = emptyText(); let count = 0;
      for await (const child of this.tree.children(classes)) {
        if (omitClass && await this.matches(child, omitClass)) continue;
        if (count++) await this.text.append(value, await this.text.from([" "]));
        await this.text.append(value, await this.scalar(child));
      }
      if (count) await this.attribute("class", value);
    }
    const seen = new BackedTextSet(this.storage, this.text);
    await seen.add(await this.text.from(["id"])); await seen.add(await this.text.from(["class"]));
    const imageStyles: string[] = [];
    const directionStyles = emptyText();
    for await (const pair of this.tree.children(entries)) {
      const keyNode = await this.at(pair, 0), key = await this.scalar(keyNode), value = await this.at(pair, 1);
      if (await this.matches(keyNode, "style") && !await seen.has(key)) {
        await seen.add(key);
        let property = "", setting = "", inValue = false, trailing = false, invalid = false;
        const finish = async () => {
          if (property || inValue) {
            if (invalid || !inValue || !(property === "direction" && ["ltr", "rtl"].includes(setting) || property === "unicode-bidi" && ["isolate", "isolate-override"].includes(setting))) await this.fail("Unsupported HTML style");
            await this.text.append(directionStyles, await this.text.from([`${directionStyles.units ? ";" : ""}${property}:${setting}`]));
          }
          property = ""; setting = ""; inValue = false; trailing = false; invalid = false;
        };
        for await (const chunk of this.tree.scalarChunks(value)) for (const char of chunk) {
          if (char === ";") {await finish(); continue;}
          if (!inValue && char === ":") {inValue = true; trailing = false; continue;}
          if (!char.trim()) {if (inValue ? setting : property) trailing = true; continue;}
          if (trailing || (inValue ? setting.length : property.length) >= 16) invalid = true;
          else if (inValue) setting += char.toLowerCase();
          else property += char.toLowerCase();
        }
        await finish();
        continue;
      }
      const dimension = image ? await this.tree.smallText(keyNode, 6) : undefined;
      if ((dimension === "width" || dimension === "height") && !await seen.has(key)) {
        await seen.add(key);
        const [name, size] = htmlImageWidth(await this.tree.smallText(value, 128), dimension);
        if (name === "style") imageStyles.push(size);
        else await this.attribute(name, size);
        continue;
      }
      let prefix = "", valid = true;
      for await (const chunk of this.text.chunks(key)) for (const char of chunk) {
        if (prefix.length < 6) prefix += char;
        if (!(char >= "a" && char <= "z") && !(char >= "0" && char <= "9") && char !== "-") valid = false;
      }
      const allowed = ["title", "lang", "dir", "role", "scope"].includes(await this.tree.smallText(keyNode, 5) ?? "") || prefix.startsWith("data-") || prefix.startsWith("aria-");
      const outputKey = codeBlock && !allowed ? await this.text.from(["data-"]) : key;
      if (outputKey !== key) await this.text.append(outputKey, key);
      if (!valid || (!allowed && !codeBlock) || await seen.has(outputKey)) await this.fail("Unsupported HTML attribute");
      if (await this.matches(keyNode, "dir") && !["ltr", "rtl", "auto"].includes(await this.tree.smallText(value, 4) ?? "")) await this.fail("Invalid HTML direction");
      await seen.add(outputKey); await this.attribute(outputKey, await this.scalar(value));
    }
    if (imageStyles.length) await this.text.append(directionStyles, await this.text.from([`${directionStyles.units ? ";" : ""}${imageStyles.join(";")}`]));
    if (directionStyles.units) await this.attribute("style", directionStyles);
  }
  private async url(value: TextRange): Promise<TextRange> {
    let first = true, last = "", scheme = "", boundary = false, colon = false;
    for await (const chunk of this.text.unicodeChunks(value)) for (const char of chunk) {
      if (first && !char.trim() || char.charCodeAt(0) <= 31 || char.charCodeAt(0) === 127 || char === "\\") await this.fail("Unsupported URL characters");
      first = false; last = char;
      if (!boundary && !colon) {
        if ("/?#".includes(char)) boundary = true;
        else if (char === ":") colon = true;
        else if (scheme.length < 7) scheme += char;
      }
    }
    if (last && !last.trim()) await this.fail("Unsupported URL characters");
    if (colon && !["http", "https", "mailto", "tel"].includes(scheme.toLowerCase())) await this.fail("Unsupported URI scheme");
    const result = await this.map(value, char => " \"<>`".includes(char) ? encodeURIComponent(char) : char);
    if (Number.isFinite(this.context.limits.retainedBytes)) this.context.charge("retainedBytes", result.units * 2);
    return result;
  }
  private async unique(base: TextRange, used = this.reserved): Promise<TextRange> {
    let id = base, suffix = 1;
    while (await used.has(id) || id !== base && await this.reserved.has(id)) {
      id = await this.text.from(this.text.chunks(base)); await this.text.append(id, await this.text.from([`-${suffix++}`]));
    }
    await used.add(id); await this.reserved.add(id); return id;
  }
  private async captionIsAlt(body: number, caption: number): Promise<boolean> {
    if (await this.count(body) !== 1) return false;
    const block = await this.at(body, 0);
    if (await this.tag(block) !== "Plain") return false;
    const inlines = (await this.tree.property(block, "c"))!;
    if (await this.count(inlines) !== 1) return false;
    const image = await this.at(inlines, 0);
    if (await this.tag(image) !== "Image") return false;
    const blocks = await this.at(caption, 1);
    if (!await this.count(blocks)) return false;
    const label = emptyText();
    for await (const block of this.tree.children(blocks)) {
      if (!["Plain", "Para"].includes(await this.tag(block))) return false;
      await this.text.append(label, await this.plain((await this.tree.property(block, "c"))!));
    }
    const content = (await this.tree.property(image, "c"))!;
    const alt = await this.plain(await this.at(content, 1));
    const values = new BackedTextSet(this.storage, this.text);
    await values.add(alt);
    return values.has(label);
  }
  private async plain(node: number): Promise<TextRange> {
    if (this.current) {this.top = await this.record({parent: this.top, job: this.current}); this.current = undefined;}
    const previous = this.output, stop = this.top, extracting = this.extractingText;
    this.output = emptyText(); this.extractingText = true;
    try {await this.push(this.list(node, 0, "plainInline")); await this.run(stop); return this.output;}
    finally {this.output = previous; this.extractingText = extracting;}
  }
  private async section(node: number): Promise<Section> {
    const c = (await this.tree.property(node, "c"))!, attrs = await this.at(c, 1), idNode = await this.at(attrs, 0);
    let base = await this.scalar(idNode); const explicit = base.units > 0;
    const label = !explicit || Number.isFinite(this.context.limits.retainedBytes) ? await this.plain(await this.at(c, 2)) : undefined;
    if (!explicit) {
      base = await this.map(await this.text.lower(label!), char => char === " " || char === "\n" ? "-" : "!\"#$%&'()*+,./:;<=>?@[\\]^`{|}~".includes(char) ? "" : char);
      if (!base.units) base = await this.text.from(["section"]);
    }
    const id = await this.unique(base, explicit ? this.headings : this.reserved); await this.headings.add(id);
    let number = "";
    if (!await this.includes(await this.at(attrs, 1), "unnumbered")) {
      const level = Math.min(await this.number(await this.at(c, 0)), 6);
      this.counters[level - 1]!++; this.counters.fill(0, level); number = this.counters.slice(0, level).join(".");
    }
    return {node, id, number};
  }
  private async raw(content: number, path: number): Promise<void> {
    const policy = this.options.rawContent ?? (this.options.lossy ? "escape" : "reject");
    if (policy === "reject") await this.fail("Raw content requires an explicit HTML policy", path);
    const value = await this.scalar(await this.at(content, 1));
    if (policy === "retain") {
      if (!["html", "html5"].includes(await this.tree.smallText(await this.at(content, 0), 5) ?? "")) await this.fail("Only HTML raw content can be retained", path);
      this.context.report({code: "W_RAW_CONTENT", operation: "convert", format: "html5", location: await this.location(path), message: "Retained raw HTML may contain dangerous markup; conversion is not sanitization"});
      await this.add(value);
    } else {
      if (this.options.rawContent === undefined && this.options.lossy) this.context.report({code: "W_TABLE_LOSS", operation: "convert", format: "html5", location: await this.location(path), message: "Escaped raw content"});
      await this.escape(value);
    }
  }
  private async listCheckbox(content: number): Promise<boolean | undefined> {
    if (await this.count(content) < 2) return undefined;
    const first = content + 32;
    if (await this.tag(first) !== "Str" || await this.tag((await this.tree.describe(first)).end) !== "Space") return undefined;
    const mark = await this.tree.smallText((await this.tree.property(first, "c"))!, 1);
    return mark === "☒" ? true : mark === "☐" ? false : undefined;
  }
  private async task(content: number): Promise<boolean | undefined> {
    const attrs = await this.at(content, 0), children = await this.at(content, 1);
    const id = await this.at(attrs, 0), classes = await this.at(attrs, 1), entries = await this.at(attrs, 2);
    if (await this.count(children) || !await this.matches(id, "") || await this.count(classes) !== 1 || !await this.matches(classes + 32, "task-list-marker") || await this.count(entries) !== 1) return undefined;
    const pair = entries + 32;
    if (!await this.matches(pair + 32, "checked")) return undefined;
    const value = await this.tree.smallText(await this.at(pair, 1), 5);
    return value === "true" ? true : value === "false" ? false : undefined;
  }
  private async pointer(position: number): Promise<number> {
    const bytes = await this.storage.read(position, 8); return new DataView(bytes.buffer, bytes.byteOffset, 8).getFloat64(0, true);
  }
  private async put(position: number, value: number): Promise<void> {
    const bytes = new Uint8Array(8); new DataView(bytes.buffer).setFloat64(0, value, true); await this.storage.write(position, bytes);
  }
  private async run(stop = 0): Promise<void> {
    while (this.current || this.top !== stop) {
      await this.context.cooperate();
      let job = this.current;
      this.current = undefined;
      if (!job) {
        const frame = await this.read<{parent: number; job: Job}>(this.top); this.top = frame.parent;
        job = frame.job;
      }
      if (job.op === "literal") {if (job.value) await this.add(job.value); continue;}
      if (job.op === "list") {
        if (job.mode === "plainInline" && Number.isFinite(this.context.limits.retainedBytes) && job.start === undefined) job.start = this.output.units;
        const cursor = job.cursor ?? job.node + 32, end = (await this.tree.describe(job.node)).end, index = job.index ?? 0;
        if (cursor < end) {
          const next = (await this.tree.describe(cursor)).end;
          await this.push({...job, cursor: next, index: index + 1});
          await this.push({...job, op: job.mode!, node: cursor, path: await this.path(job.path, `[${index}]`), index, last: next === end});
        } else if (job.mode === "plainInline" && Number.isFinite(this.context.limits.retainedBytes)) this.context.charge("retainedBytes", (this.output.units - job.start!) * 2);
        continue;
      }
      const part = async (index: number) => ({node: await this.at(job.node, index), path: await this.path(job.path, `[${index}]`)});
      if (job.op === "caption") {
        const blocks = await part(1);
        if (await this.count(blocks.node)) await this.push(this.list(blocks.node, blocks.path, "block"));
        else {const short = await part(0); if ((await this.tree.describe(short.node)).kind === "array") await this.push(this.list(short.node, short.path, "inline"));}
        continue;
      }
      if (job.op === "item" || job.op === "definitionBody" || job.op === "line") {
        if (job.op === "line") {if (job.index) await this.add("<br>"); await this.push(this.list(job.node, job.path, "inline"));}
        else {
          const tag = job.op === "item" ? "li" : "dd"; await this.add(`<${tag}>`);
          await this.sequence(this.list(job.node, job.path, job.op === "item" ? "itemBlock" : "block"), this.literal(`</${tag}>\n`));
        }
        continue;
      }
      if (job.op === "definition") {
        const term = await part(0), defs = await part(1); await this.add("<dt>");
        await this.sequence(this.list(term.node, term.path, "inline"), this.literal("</dt>\n"), this.list(defs.node, defs.path, "definitionBody")); continue;
      }
      if (job.op === "tableColumns") {
        const columns = await part(2), count = await this.count(columns.node), index = this.storage.allocate(count * 8);
        let i = 0;
        if (job.explicitWidths) await this.add("<colgroup>\n");
        for await (const column of this.tree.children(columns.node)) {
          await this.put(index + i++ * 8, column);
          if (job.explicitWidths) {
            const w = await this.at(column, 1);
            await this.add(await this.tag(w) === "ColWidth" ? `<col style="width: ${Math.trunc(100 * await this.number((await this.tree.property(w, "c"))!))}%" />\n` : "<col />\n");
          }
        }
        if (job.explicitWidths) await this.add("</colgroup>\n");
        const head = await part(3), bodies = await part(4), foot = await part(5), extra = {columns: index, columnCount: count};
        await this.sequence({op: "section", ...head, ...extra, header: true}, this.list(bodies.node, bodies.path, "body", extra), {op: "section", ...foot, ...extra, header: false}, this.literal("</table>\n")); continue;
      }
      if (job.op === "section" || job.op === "body") {
        const attrs = await part(0), rows = await part(job.op === "body" ? 3 : 1);
        if (job.op === "section" && !await this.count(rows.node)) continue;
        const tag = job.op === "body" ? "tbody" : job.header ? "thead" : "tfoot";
        await this.add(`<${tag}`); await this.attrs(attrs.node); await this.add(">\n");
        const extra = {columns: job.columns!, columnCount: job.columnCount!, header: job.header ?? false, rowHeads: 0};
        const rowJob = this.list(rows.node, rows.path, "row", {...extra, occupancy: this.storage.allocate(job.columnCount! * 8)});
        if (job.op === "body") {
          rowJob.rowHeads = await this.number((await part(1)).node);
          const heads = await part(2);
          await this.sequence(this.list(heads.node, heads.path, "row", {...extra, header: true, occupancy: this.storage.allocate(job.columnCount! * 8)}), rowJob, this.literal(`</${tag}>\n`));
        } else await this.sequence(rowJob, this.literal(`</${tag}>\n`));
        continue;
      }
      if (job.op === "row") {
        const cells = await part(1); await this.add("<tr"); await this.attrs((await part(0)).node); await this.add(">\n");
        await this.sequence({...job, ...cells, op: "cells", row: job.index!, column: 0, index: 0, cursor: cells.node + 32}, this.literal("</tr>\n")); continue;
      }
      if (job.op === "cells") {
        const cursor = job.cursor!, end = (await this.tree.describe(job.node)).end;
        if (cursor >= end) continue;
        let column = job.column!;
        while (await this.pointer(job.occupancy! + column * 8) > job.row!) {column++; await this.context.cooperate();}
        const rows = await this.number(await this.at(cursor, 2)), span = await this.number(await this.at(cursor, 3));
        for (let i = 0; i < span; i++) {await this.put(job.occupancy! + (column + i) * 8, job.row! + rows); await this.context.cooperate();}
        await this.push({...job, cursor: (await this.tree.describe(cursor)).end, column: column + span, index: job.index! + 1});
        let head = job.header || column < job.rowHeads!;
        for await (const pair of this.tree.children(await this.at(cursor + 32, 2))) {
          const name = await this.tree.smallText(await this.at(pair, 0), 5);
          if (name !== "role" && name !== "scope") continue;
          let word = "", trailing = false, invalid = false;
          for await (const chunk of this.tree.scalarChunks(await this.at(pair, 1))) for (const char of chunk) {
            if (!char.trim()) {if (word) trailing = true;}
            else if (trailing || word.length >= 12) invalid = true;
            else word += char;
          }
          if (!invalid && (name === "role" ? ["rowheader", "columnheader"].includes(word) : ["row", "col", "rowgroup", "colgroup"].includes(word.toLowerCase()))) head = true;
        }
        const path = await this.path(job.path, `[${job.index}]`), tag = head ? "th" : "td";
        await this.add(`<${tag}`);
        if (span !== 1) await this.attribute("colspan", String(span)); if (rows !== 1) await this.attribute("rowspan", String(rows));
        await this.attrs(cursor + 32);
        const columnNode = await this.pointer(job.columns! + column * 8), cellAlign = await this.tag(await this.at(cursor, 1));
        const align = alignment[cellAlign === "AlignDefault" ? await this.tag(columnNode + 32) : cellAlign]!;
        if (align) await this.attribute("style", `text-align: ${align};`);
        await this.add(">"); await this.sequence(this.list(await this.at(cursor, 4), await this.path(path, "[4]"), "block"), this.literal(`</${tag}>\n`)); continue;
      }
      const tag = await this.tag(job.node), content = await this.tree.property(job.node, "c"), cp = await this.path(job.path, ".c");
      const child = async (index: number) => ({node: await this.at(content!, index), path: await this.path(cp, `[${index}]`)});
      if (job.op === "plainInline") {
        if (tag === "Str") await this.add(await this.scalar(content!));
        else if (["Space", "SoftBreak", "LineBreak"].includes(tag)) await this.add(" ");
        else if (["Code", "Math", "RawInline"].includes(tag)) await this.add(await this.scalar(await this.at(content!, 1)));
        else if (tag !== "Note") await this.push(this.list(["Span", "Link", "Image", "Quoted", "Cite"].includes(tag) ? await this.at(content!, 1) : content!, 0, "plainInline"));
        continue;
      }
      if (job.op === "inline") {
        if (tag === "Str") await this.escape(content!);
        else if (tag === "Space") await this.add(" ");
        else if (tag === "SoftBreak") await this.add(this.options.wrap === "none" ? " " : "\n");
        else if (tag === "LineBreak") await this.add("<br>");
        else if (formatting[tag]) {
          await this.add(`<${formatting[tag]}${tag === "SmallCaps" ? ' class="smallcaps"' : ""}>`);
          await this.sequence(this.list(content!, cp, "inline"), this.literal(`</${formatting[tag]}>`));
        } else if (tag === "Quoted") {
          const single = await this.tag(await this.at(content!, 0)) === "SingleQuote", inner = await child(1);
          await this.add(single ? "‘" : "“"); await this.sequence(this.list(inner.node, inner.path, "inline"), this.literal(single ? "’" : "”"));
        } else if (tag === "Cite") {
          await this.add('<span class="citation" data-cites="'); let index = 0;
          for await (const citation of this.tree.children(await this.at(content!, 0))) {
            if (index++) await this.add(" ");
            await this.escape(await this.scalar((await this.tree.property(citation, "citationId"))!), true);
          }
          await this.add('">'); const inner = await child(1);
          await this.sequence(this.list(inner.node, inner.path, "inline"), this.literal("</span>"));
        }
        else if (tag === "Code") {
          await this.add("<code"); await this.attrs(await this.at(content!, 0)); await this.add(">"); await this.escape(await this.scalar(await this.at(content!, 1))); await this.add("</code>");
        } else if (tag === "Math") {
          const inline = await this.tag(await this.at(content!, 0)) === "InlineMath";
          await this.add(`<span class="math ${inline ? "inline" : "display"}">`);
          let source = "";
          for await (const chunk of this.tree.scalarChunks(await this.at(content!, 1))) {
            await this.context.cooperate(chunk.length); this.context.charge("retainedBytes", chunk.length * 2); source += chunk;
          }
          for (const token of htmlMath(source, inline, this.context)) {
            if (token.markup) await this.add(token.text); else await this.escape(token.text);
          }
          await this.add("</span>");
        } else if (tag === "RawInline") {
          if (this.options.rawContent !== undefined) await this.raw(content!, job.path);
          else if (["html", "html5"].includes(await this.tree.smallText(await this.at(content!, 0), 5) ?? "")) {
            await this.add(await this.scalar(await this.at(content!, 1)));
          }
        } else if (tag === "Span") {
          const task = await this.task(content!);
          if (task !== undefined) await this.add(task ? '<input type="checkbox" checked="" />' : '<input type="checkbox" />');
          else {const inner = await child(1); await this.add("<span"); await this.attrs(await this.at(content!, 0)); await this.add(">"); await this.sequence(this.list(inner.node, inner.path, "inline"), this.literal("</span>"));}
        } else if (tag === "Link" || tag === "Image") {
          const image = tag === "Image", target = await this.at(content!, 2), attrs = await this.at(content!, 0), label = await child(1);
          const source = image && this.resource ? await this.resource(target + 32) : undefined;
          const url = source ? await this.embeddedUrl(source) : await this.url(await this.scalar(target + 32));
          const title = await this.scalar(await this.at(target, 1));
          await this.add(image ? "<img" : "<a"); await this.attribute(image ? "src" : "href", url);
          if (image) await this.attribute("alt", await this.plain(label.node));
          if (title.units) await this.attribute("title", title);
          if (title.units) for await (const pair of this.tree.children(await this.at(attrs, 2))) if (await this.matches(pair + 32, "title")) await this.fail("Duplicate HTML title attribute", job.path);
          await this.attrs(attrs, undefined, undefined, image); await this.add(">");
          if (!image) await this.sequence(this.list(label.node, label.path, "inline"), this.literal("</a>"));
        } else if (tag === "Note") {
          const index = ++this.noteCount, id = await this.unique(await this.text.from([`fn${index}`])), ref = await this.unique(await this.text.from([`fnref${index}`]));
          if (Number.isFinite(this.context.limits.references)) this.context.charge("references", 1);
          await this.notes.set(BigInt(index), BigInt(await this.record({node: content!, path: cp, id, ref})));
          await this.add("<a"); const href = await this.text.from(["#"]); await this.text.append(href, await this.text.from(this.text.chunks(id)));
          await this.attribute("href", href); await this.attribute("id", ref); await this.add(` class="footnote-ref" role="doc-noteref"><sup>${index}</sup></a>`);
        }
        continue;
      }
      if (tag === "Plain" || tag === "Para") {
        if (tag === "Para") await this.add("<p>");
        const item = job.op === "itemBlock", checked = item && !job.index ? await this.listCheckbox(content!) : undefined;
        const newline = item ? !job.last : tag === "Para";
        const end = (tag === "Para" ? "</p>" : "") + (newline ? "\n" : "");
        if (checked === undefined) await this.sequence(this.list(content!, cp, "inline"), this.literal(end));
        else {
          await this.add(checked ? '<label><input type="checkbox" checked="" />' : '<label><input type="checkbox" />');
          await this.sequence(this.list(content!, cp, "inline", {cursor: await this.at(content!, 2), index: 2}), this.literal("</label>"), this.literal(end));
        }
      } else if (tag === "CodeBlock") {
        const attrs = await this.at(content!, 0), language = await this.language(attrs), code = await this.at(content!, 1);
        if (!language) {await this.add("<pre"); await this.attrs(attrs, undefined, undefined, false, true); await this.add("><code>"); await this.escape(await this.scalar(code), false, true); await this.add("</code></pre>\n"); continue;}
        let id = await this.scalar(await this.at(attrs, 0));
        if (!id.units) id = await this.unique(await this.text.from([`cb${++this.codeCount}`]));
        await this.add('<div class="sourceCode"'); await this.attribute("id", id); await this.add("><pre");
        let classes = "sourceCode";
        for await (const child of this.tree.children(await this.at(attrs, 1))) {
          let name = "";
          for await (const chunk of this.tree.scalarChunks(child)) {this.context.charge("retainedBytes", chunk.length * 2); name += chunk;}
          classes += " " + (name === "numberLines" ? "numberSource" : codeLanguage([name]) === language ? language : name);
        }
        await this.attrs(attrs, emptyText(), classes, false, true); await this.add('><code'); await this.attribute("class", `sourceCode ${language}`); await this.add(">");
        let source = "";
        for await (const chunk of this.tree.scalarChunks(code)) {await this.context.cooperate(chunk.length); this.context.charge("retainedBytes", chunk.length * 2); source += chunk;}
        let line = 0, open = false;
        for (const token of highlightCode(source, language, this.context)) {
          const parts = token.text.split("\n");
          for (const [index, part] of parts.entries()) {
            if (index) {if (open) await this.add("</span>"); await this.add("\n"); open = false;}
            if (!part && index === parts.length - 1) continue;
            if (!open) {
              const base = await this.text.from(this.text.chunks(id)); await this.text.append(base, await this.text.from([`-${++line}`]));
              const anchor = await this.unique(base), href = await this.text.from(["#"]); await this.text.append(href, anchor);
              await this.add("<span"); await this.attribute("id", anchor); await this.add("><a"); await this.attribute("href", href); await this.add(' aria-hidden="true" tabindex="-1"></a>'); open = true;
            }
            if (part) {if (token.kind) await this.add(`<span class="${token.kind}">`); await this.escape(part); if (token.kind) await this.add("</span>");}
          }
        }
        if (open) await this.add("</span>");
        await this.add("</code></pre></div>\n");
      } else if (tag === "RawBlock") {
        if (this.options.rawContent === undefined && ["html", "html5"].includes(await this.tree.smallText(await this.at(content!, 0), 5) ?? "")) {
          await this.add(await this.scalar(await this.at(content!, 1)));
        } else await this.raw(content!, job.path);
        await this.add("\n");
      }
      else if (tag === "Header") {
        const known = await this.sectionByNode.get(BigInt(job.node)), section = known === undefined ? await this.section(job.node) : await this.read<Section>(Number(known));
        const level = Math.min(await this.number(await this.at(content!, 0)), 6), inner = await child(2);
        await this.add(`<h${level}`); await this.attrs(await this.at(content!, 1), section.id);
        if (this.options.numberSections && section.number) await this.attribute("data-number", section.number);
        await this.add(">");
        if (this.options.numberSections && section.number) {await this.add('<span class="header-section-number">'); await this.escape(section.number); await this.add("</span> ");}
        await this.sequence(this.list(inner.node, inner.path, "inline"), this.literal(`</h${level}>\n`));
      } else if (tag === "HorizontalRule") await this.add("<hr />\n");
      else if (tag === "BlockQuote" || tag === "Div") {
        let blockTag = tag === "Div" ? "div" : "blockquote";
        const inner = tag === "Div" ? await child(1) : {node: content!, path: cp};
        if (tag === "Div") {
          for await (const name of this.tree.children(await this.at(await this.at(content!, 0), 1))) {
            if (await this.matches(name, "section")) {blockTag = "section"; break;}
          }
        }
        await this.add(`<${blockTag}`);
        if (tag === "Div") await this.attrs(await this.at(content!, 0), undefined, undefined, false, false, blockTag === "section" ? "section" : undefined);
        await this.add(tag === "Div" ? ">" : await this.count(inner.node) ? ">\n" : ">\n\n");
        await this.sequence(this.list(inner.node, inner.path, "block"), this.literal(`</${blockTag}>\n`));
      } else if (tag === "BulletList" || tag === "OrderedList") {
        const ordered = tag === "OrderedList", listTag = ordered ? "ol" : "ul";
        await this.add(`<${listTag}`);
        if (ordered) {
          const attrs = await this.at(content!, 0), start = await this.number(attrs + 32), style = await this.tag(await this.at(attrs, 1));
          if (start !== 1) await this.attribute("start", String(start));
          const numbering: Record<string, string> = {Example: "1", Decimal: "1", LowerRoman: "i", UpperRoman: "I", LowerAlpha: "a", UpperAlpha: "A"};
          if (numbering[style]) await this.attribute("type", numbering[style]!);
        }
        const items = ordered ? await child(1) : {node: content!, path: cp};
        if (!ordered) {
          let all = true;
          for await (const item of this.tree.children(items.node)) {
            await this.context.cooperate();
            if (!await this.count(item)) {all = false; break;}
            const first = item + 32, tag = await this.tag(first);
            if (tag !== "Plain" && tag !== "Para" || await this.listCheckbox((await this.tree.property(first, "c"))!) === undefined) {all = false; break;}
          }
          if (all) await this.add(' class="task-list"');
        }
        await this.add(">\n");
        await this.sequence(this.list(items.node, items.path, "item"), this.literal(job.op === "itemBlock" && job.last ? `</${listTag}>` : `</${listTag}>\n`));
      } else if (tag === "DefinitionList" || tag === "LineBlock") {
        await this.add(tag === "DefinitionList" ? "<dl>\n" : '<div class="line-block">');
        await this.sequence(this.list(content!, cp, tag === "DefinitionList" ? "definition" : "line"), this.literal(tag === "DefinitionList" ? "</dl>\n" : "</div>\n"));
      } else if (tag === "Figure") {
        const body = await child(2), caption = await child(1); await this.add("<figure"); await this.attrs(await this.at(content!, 0)); await this.add(">");
        await this.sequence(this.list(body.node, body.path, "block"), this.literal(await this.captionIsAlt(body.node, caption.node) ? '<figcaption aria-hidden="true">' : "<figcaption>"), {op: "caption", ...caption}, this.literal("</figcaption></figure>\n"));
      } else if (tag === "Table") {
        await this.add("<table"); await this.attrs(await this.at(content!, 0));
        let width = 0, explicitWidths = false;
        for await (const col of this.tree.children(await this.at(content!, 2))) {
          const w = await this.at(col, 1);
          if (await this.tag(w) === "ColWidth") {explicitWidths = true; width += await this.number((await this.tree.property(w, "c"))!);}
        }
        if (width > 0 && width < 1) await this.attribute("style", `width:${htmlTablePercent(width)}%;`);
        await this.add(">\n");
        const columns: Job = {op: "tableColumns", node: content!, path: cp, explicitWidths};
        const caption = await child(1), short = await this.at(caption.node, 0), long = await this.at(caption.node, 1);
        const hasCaption = await this.count(long) || (await this.tree.describe(short)).kind === "array" && await this.count(short);
        if (hasCaption) {
          await this.add("<caption>"); await this.sequence({op: "caption", ...caption}, this.literal("</caption>\n"), columns);
        } else await this.push(columns);
      }
    }
  }
  private async meta(metadata: number, key: string): Promise<TextRange | undefined> {
    const node = await this.tree.property(metadata, key);
    if (node === undefined) return undefined;
    const tag = await this.tag(node), content = (await this.tree.property(node, "c"))!;
    if (tag === "MetaString") return this.scalar(content);
    if (tag === "MetaInlines") return this.plain(content);
    return this.fail(`${key} metadata must be text or inlines`, 0, "E_OPTION");
  }
  async templateMetadata(storage: PagedStorage, variables?: BackedJson): Promise<BackedJson> {
    const result = new BackedJson(storage, units => this.context.cooperate(units));
    const keys = new BackedTextSet(this.storage, this.text);
    await result.begin("object");
    for (const key of ["body", "header-includes", "include-before", "include-after"]) await keys.add(await this.text.from([key]));
    // Each traversal frame stores its parent, cursor, end and metadata mode.
    // Both explicit JSON variables and rendered metadata stay in caller storage.
    for (const source of variables ? [variables, this.tree] : [this.tree]) {
      const typed = source === this.tree;
      const root = typed ? (await source.property(source.rootPosition, "meta"))! : source.rootPosition;
      const frame = async (parent: number, node: number, mode: number): Promise<number> => {
        const bytes = new Uint8Array(32), view = new DataView(bytes.buffer);
        [parent, node + 32, (await source.describe(node)).end, mode].forEach((n, i) => view.setFloat64(i * 8, n, true));
        return this.storage.append(bytes);
      };
      let stack = await frame(0, root, typed ? 1 : 0);
      while (stack) {
        await this.context.cooperate();
        const bytes = await this.storage.read(stack, 32), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
        const parent = view.getFloat64(0, true), end = view.getFloat64(16, true), mode = view.getFloat64(24, true);
        let node = view.getFloat64(8, true);
        if (node >= end) {if (parent) await result.end(); stack = parent; continue;}
        let header = await source.describe(node);
        if (header.kind === "key") {
          const key = await this.text.from(source.scalarChunks(node));
          node = header.end; header = await source.describe(node);
          if (!parent && typed && await keys.has(key)) {
            view.setFloat64(8, header.end, true); await this.storage.write(stack, bytes); continue;
          }
          if (!parent) await keys.add(key);
          await result.begin("key"); for await (const chunk of this.text.chunks(key)) await result.text(chunk); await result.end();
        }
        view.setFloat64(8, header.end, true); await this.storage.write(stack, bytes);
        if (!mode) {
          await result.begin(header.kind);
          if (header.kind === "object" || header.kind === "array") stack = await frame(stack, node, 0);
          else {for await (const chunk of source.scalarChunks(node)) await result.text(chunk); await result.end();}
          continue;
        }
        const tag = await this.tag(node), content = (await source.property(node, "c"))!;
        if (tag === "MetaMap" || tag === "MetaList") {
          await result.begin(tag === "MetaMap" ? "object" : "array"); stack = await frame(stack, content, 1); continue;
        }
        if (tag === "MetaBool") {
          await result.begin("literal"); for await (const chunk of source.scalarChunks(content)) await result.text(chunk); await result.end(); continue;
        }
        const body = this.output; this.output = emptyText();
        if (tag === "MetaString") await this.escape(await this.scalar(content));
        else {await this.push(this.list(content, await this.path(0, "$.metadata"), tag === "MetaInlines" ? "inline" : "block")); await this.run();}
        const rendered = this.output; this.output = body;
        await result.begin("string");
        let pending = "";
        for await (const chunk of this.text.chunks(rendered)) {if (pending) await result.text(pending); pending = chunk;}
        await result.text(tag === "MetaBlocks" && pending.endsWith("\n") ? pending.slice(0, -1) : pending);
        await result.end();
        this.context.charge("retainedBytes", rendered.units * 2);
      }
    }
    await result.end();
    return result;
  }
  private async contents(): Promise<void> {
    await this.add('<nav id="TOC" role="doc-toc">\n<ul>\n');
    // Heading levels bound this stack to at most six entries.
    const levels: number[] = [];
    for (let i = 0; i < this.sectionCount; i++) {
      const section = await this.read<Section>(Number(await this.sections.get(BigInt(i))));
      const content = (await this.tree.property(section.node, "c"))!, attrs = await this.at(content, 1), level = await this.number(content + 32);
      if (level > (this.options.tocDepth ?? 3) || await this.includes(await this.at(attrs, 1), "unlisted")) continue;
      if (levels.length && level > levels[levels.length - 1]!) await this.add("<ul>\n");
      else if (levels.length) {
        await this.add("</li>\n");
        while (levels.length > 1 && level < levels[levels.length - 1]!) {await this.add("</ul>\n</li>\n"); levels.pop();}
        levels.pop();
      }
      levels.push(level); await this.add("<li><a");
      const href = await this.text.from(["#"]); await this.text.append(href, await this.text.from(this.text.chunks(section.id)));
      await this.attribute("href", await this.url(href)); await this.add(">");
      if (this.options.numberSections && section.number) {await this.add('<span class="toc-section-number">'); await this.escape(section.number); await this.add("</span> ");}
      await this.escape(await this.plain(await this.at(content, 2))); await this.add("</a>");
    }
    if (levels.length) await this.add("</li>\n");
    while (levels.length > 1) {await this.add("</ul>\n</li>\n"); levels.pop();}
    await this.add("</ul>\n</nav>\n");
  }
  async render(): Promise<TextRange> {
    const blocks = (await this.tree.property(this.tree.rootPosition, "blocks"))!, metadata = (await this.tree.property(this.tree.rootPosition, "meta"))!;
    const end = (await this.tree.describe(blocks)).end;
    for (let position = blocks; position < end;) {
      const header = await this.tree.describe(position); await this.context.cooperate();
      if (header.kind === "object" && this.options.standalone && !this.highlighted) {
        const tag = await this.tree.property(position, "t");
        if (tag !== undefined && await this.tree.smallText(tag, 9) === "CodeBlock") {
          this.highlighted = !!await this.language(await this.at((await this.tree.property(position, "c"))!, 0));
        }
      }
      if (header.kind === "array" && header.children === 3) {
        const id = position + 32, classes = (await this.tree.describe(id)).end, entries = (await this.tree.describe(classes)).end;
        if ((await this.tree.describe(id)).kind === "string" && (await this.tree.describe(classes)).kind === "array" && (await this.tree.describe(entries)).kind === "array") {
          const value = await this.scalar(id); if (value.units) await this.reserved.add(value);
        }
      }
      position = header.kind === "array" || header.kind === "object" ? position + 32 : header.end;
    }
    if (this.options.toc) for (let position = blocks; position < end;) {
      const header = await this.tree.describe(position); await this.context.cooperate();
      if (header.kind === "object") {
        const tag = await this.tree.property(position, "t");
        if (tag !== undefined && await this.tree.smallText(tag, 6) === "Header") {
          const value = await this.section(position), section = await this.record(value);
          if (Number.isFinite(this.context.limits.references)) this.context.charge("references", 1);
          if (Number.isFinite(this.context.limits.retainedBytes)) this.context.charge("retainedBytes", (value.id.units + value.number.length) * 2);
          await this.sections.set(BigInt(this.sectionCount++), BigInt(section)); await this.sectionByNode.set(BigInt(position), BigInt(section));
        }
      }
      position = header.kind === "array" || header.kind === "object" ? position + 32 : header.end;
    }
    const title = await this.meta(metadata, "title") ?? emptyText(), lang = await this.meta(metadata, "lang") ?? (this.sidecars?.language ? await this.text.from(this.sidecars.language()) : undefined), dir = await this.meta(metadata, "dir") ?? (this.sidecars?.direction ? await this.text.from([this.sidecars.direction]) : undefined);
    if (dir) {
      let value = "";
      if (dir.units <= 4) for await (const chunk of this.text.chunks(dir)) value += chunk;
      if (!["ltr", "rtl", "auto"].includes(value)) await this.fail("Invalid dir metadata", 0, "E_OPTION");
    }
    if (this.options.standalone) {
      await this.add('<!DOCTYPE html>\n<html'); if (lang) await this.attribute("lang", lang); if (dir) await this.attribute("dir", dir);
      await this.add('>\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>'); await this.escape(title); await this.add("</title>\n"); if (this.highlighted) await this.add(highlightStylesheet(this.options.highlightStyle));
      for (const path of this.options.css ?? []) {await this.add('<link rel="stylesheet"'); await this.attribute("href", await this.url(await this.text.from([path]))); await this.add(">\n");}
       await this.add("</head>\n<body>\n");
    }
    if (this.options.toc && this.options.standalone) await this.contents();
    await this.push(this.list(blocks, await this.path(0, "$.blocks"), "block")); await this.run();
    if (this.noteCount) {
      await this.add('<section id="footnotes" class="footnotes footnotes-end-of-document" role="doc-endnotes">\n<hr />\n<ol>\n');
      for (let i = 1; i <= this.noteCount; i++) {
        const note = await this.read<Note>(Number(await this.notes.get(BigInt(i))));
        await this.add("<li"); await this.attribute("id", note.id); await this.add(">");
        const end = (await this.tree.describe(note.node)).end;
        let paragraph = false, index = 0;
        for await (const node of this.tree.children(note.node)) {
          const path = await this.path(note.path, `[${index++}]`);
          paragraph = (await this.tree.describe(node)).end === end && await this.tag(node) === "Para";
          if (paragraph) {
            await this.add("<p>");
            await this.push(this.list((await this.tree.property(node, "c"))!, await this.path(path, ".c"), "inline"));
          } else await this.push({op: "block", node, path});
          await this.run();
        }
        await this.add("<a"); const href = await this.text.from(["#"]); await this.text.append(href, await this.text.from(this.text.chunks(note.ref)));
        await this.attribute("href", href); await this.add(' class="footnote-back" role="doc-backlink">↩</a>');
        if (paragraph) await this.add("</p>");
        await this.add("</li>\n");
      }
      await this.add("</ol>\n</section>\n");
    }
    if (this.options.standalone) await this.add("</body>\n</html>\n");
    if (Number.isFinite(this.context.limits.retainedBytes)) this.context.charge("retainedBytes", this.output.units * 2);
    return this.output;
  }
}

export async function writeRetainedHtml(tree: BackedJson, context: ExecutionContext, working: WorkingStorageOptions, options: ConversionOptions, includes?: RetainedOptions, resource?: HtmlResource, sidecars?: RetainedDocumentSidecars): Promise<void> {
  const owner = {fs: working.fs, cwd: working.directory, env: {}, signal: context.signal ?? new AbortController().signal};
  const pages = working.cacheBytes === undefined ? undefined : working.cacheBytes / 16384;
  const storage = new PagedStorage(owner, pages);
  const release = context.onClose(() => storage.close());
  const metadataStorage = options.template ? new PagedStorage(owner, pages) : undefined;
  const releaseMetadata = metadataStorage ? context.onClose(() => metadataStorage.close()) : undefined;
  let failure: {reason: unknown} | undefined;
  try {
    const writer = new HtmlTape(tree, storage, context, options, resource, sidecars), result = await writer.render();
    const included = includes ? await includes.render(writer.text.unicodeChunks(result), metadataStorage ? variables => writer.templateMetadata(metadataStorage, variables) : undefined) : undefined;
    const diagnostics = context.snapshotDiagnostics();
    if (options.failIfWarnings && diagnostics.length) {
      const first = diagnostics[0]!;
      throw new PandocError("E_WARNINGS", "convert", `Warnings rejected: ${first.code}: ${first.message}`, first.format, first.location);
    }
    await reserveRetainedOutput(included ?? (() => writer.text.unicodeChunks(result)), context, options.eol);
    const chunks = async function* () {
      const encoder = new TextEncoder();
      for await (const chunk of included ? included() : writer.text.unicodeChunks(result)) yield encoder.encode(options.eol === "crlf" ? chunk.split("\n").join("\r\n") : chunk);
    };
    if (Number.isFinite(context.limits.outputBytes) && !Number.isFinite(context.limits.references) && !Number.isFinite(context.limits.retainedBytes)) {
      let length = 0; for await (const bytes of chunks()) {length += bytes.length; context.bound("outputBytes", length);}
    }
    await emitRetainedOutput(chunks(), context);
  } catch (reason) {failure = {reason};}
  try {await metadataStorage?.close();} catch (reason) {failure ??= {reason};}
  finally {releaseMetadata?.();}
  try {await storage.close();} catch (reason) {failure ??= {reason};}
  finally {release();}
  if (failure) throw failure.reason;
}
