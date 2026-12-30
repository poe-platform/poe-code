import {layoutRetainedPlainTable} from "./retained-plain-table.js";
import {plainListPrefix, plainScriptText} from "./plain-writer.js";
import {emitRetainedOutput, reserveRetainedOutput} from "./retained-output-budgets.js";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {BackedText, emptyText, type TextRange} from "./backed-text.js";
import type {backedJsonOrder} from "./backed-json-order.js";
import type {BackedJson} from "./backed-json.js";
import type {ExecutionContext} from "./execution.js";
import type {ConversionOptions, WorkingStorageOptions} from "./types.js";
import {readJsonNumber} from "./json-number.js";
import {PandocError, PandocWarningsError} from "./errors.js";

type Job = {
  op: string; node: number; path: number; stage?: number; mode?: string;
  cursor?: number; end?: number; index?: number; text?: TextRange; count?: number;
  previous?: string; tag?: string; sep?: string; skip?: boolean; byCount?: boolean;
  style?: string; delimiter?: string; start?: number; first?: string; rest?: string; empty?: string;
  table?: number | undefined; parts?: Job[]; setCount?: number; noJoin?: boolean; always?: boolean;
  flatten?: boolean | undefined;
  leading?: boolean; trailing?: boolean;
  breaks?: number;
};

/** All pending writer calls, paths and intermediate text live in caller storage.
 * Jobs contain fixed-size references and at most three structural child jobs. */
class PlainTape {
  readonly text: BackedText;
  private top = 0;
  constructor(private readonly tree: BackedJson, private readonly storage: PagedStorage,
    private readonly context: ExecutionContext, private readonly options: ConversionOptions) {
    this.text = new BackedText(storage, units => context.cooperate(units));
  }
  private reserveJoin(value: TextRange, parts: number): void {
    if (!Number.isFinite(this.context.limits.references) && !Number.isFinite(this.context.limits.retainedBytes)) return;
    this.context.bound("outputBytes", value.units);
    if (Number.isFinite(this.context.limits.retainedBytes)) this.context.charge("retainedBytes", value.units * 2);
    this.context.charge("references", parts);
  }
  private async lineCount(value: TextRange): Promise<number> {
    let lines = 1;
    for await (const chunk of this.text.chunks(value)) for (const char of chunk) if (char === "\n") lines++;
    return lines;
  }
  private async lineBoundary(value: TextRange, end: boolean): Promise<boolean> {
    for await (const chunk of this.text.chunks(end ? {...value, first: value.last} : value))
      return end ? chunk.endsWith("\n") : chunk.startsWith("\n");
    return false;
  }
  private async record(value: unknown): Promise<number> {
    const payload = new TextEncoder().encode(JSON.stringify(value)), bytes = new Uint8Array(8 + payload.length);
    new DataView(bytes.buffer).setFloat64(0, payload.length, true); bytes.set(payload, 8);
    return this.storage.append(bytes);
  }
  private async read<T>(position: number): Promise<T> {
    const header = await this.storage.read(position, 8);
    const length = new DataView(header.buffer, header.byteOffset, 8).getFloat64(0, true);
    return JSON.parse(new TextDecoder().decode(await this.storage.read(position + 8, length))) as T;
  }
  private async push(job: Job): Promise<void> {this.top = await this.record({parent: this.top, job});}
  private async path(parent: number, suffix: string): Promise<number> {return this.record({parent, suffix});}
  private async location(path: number): Promise<string> {
    let result = "";
    while (path) {const part = await this.read<{parent: number; suffix: string}>(path); result = part.suffix + result; path = part.parent; await this.context.cooperate();}
    return result;
  }
  private async fail(path: number, message: string): Promise<never> {
    throw new PandocError("E_CAPABILITY", "convert", message, "plain", await this.location(path));
  }
  private async at(node: number, index: number): Promise<number> {
    let child = node + 32;
    for (let i = 0; i < index; i++) child = (await this.tree.describe(child)).end;
    return child;
  }
  private async number(node: number): Promise<number> {return readJsonNumber(this.tree.scalarChunks(node), units => this.context.cooperate(units));}
  private async tag(node: number): Promise<string> {return (await this.tree.smallText((await this.tree.property(node, "t"))!, 32))!;}
  private list(node: number, path: number, mode: string, sep = "", skip = false, byCount = false): Job {return {op: "list", node, path, mode, sep, skip, byCount};}
  private post(node: number, path: number, mode: string): Job {return {op: "post", node, path, mode};}
  private async subscriptInlines(root: number): Promise<boolean> {
    let parent = root, node = root + 32;
    while (true) {
      await this.context.cooperate();
      if (node >= (await this.tree.describe(parent)).end) {
        if (parent === root) return true;
        const content = (await this.tree.describe(parent)).parent;
        const span = await this.tree.describe((await this.tree.describe(content)).parent);
        parent = span.parent; node = span.end;
        continue;
      }
      const tag = await this.tag(node);
      if (tag === "Span") {
        parent = await this.at((await this.tree.property(node, "c"))!, 1); node = parent + 32;
      } else {
        if (!["Str", "Space", "SoftBreak", "LineBreak"].includes(tag)) return false;
        node = (await this.tree.describe(node)).end;
      }
    }
  }
  private async script(value: TextRange, subscript: boolean, prefix: string, leading: boolean, trailing: boolean): Promise<{text: TextRange; enclosed: boolean}> {
    if (Number.isFinite(this.context.limits.retainedBytes)) this.context.charge("retainedBytes", value.units * 2);
    // Check the entire script before emitting Unicode: a later unsupported
    // character makes the whole script fall back to its original text.
    for await (const chunk of this.text.chunks(value)) if (plainScriptText(chunk, subscript) === undefined) {
      const output = await this.text.from([prefix, leading ? " " : ""]);
      // Pandoc renders the entire script as literal text, including its spaces.
      await this.text.append(output, await this.text.from(this.text.chunks(value)));
      await this.text.append(output, await this.text.from([trailing ? " " : "", ")"]));
      this.reserveJoin(output, 3);
      return {text: output, enclosed: true};
    }
    const chunks = this.text.chunks(value);
    return {text: await this.text.from((async function* () {
      for await (const chunk of chunks) yield plainScriptText(chunk, subscript)!;
    })()), enclosed: false};
  }
  async render(): Promise<TextRange> {
    const blocks = (await this.tree.property(this.tree.rootPosition, "blocks"))!;
    await this.push(this.list(blocks, await this.path(0, "$.blocks"), "block", "", true));
    let result = emptyText(), count = 0, smallCaps = 0, leading = false, trailing = false, breaks = 0;
    while (this.top) {
      await this.context.cooperate();
      const frame = await this.read<{parent: number; job: Job}>(this.top);
      this.top = frame.parent;
      const job = frame.job;
      if (job.op === "empty") {result = emptyText(); count = breaks = 0; leading = trailing = false; continue;}
      if (job.op === "scalar") {result = await this.text.from(this.tree.scalarChunks(job.node)); count = 1; breaks = 0; leading = trailing = false; continue;}
      if (job.op === "post") {
        if (job.mode === "SmallCaps") smallCaps--;
        if (job.mode === "Subscript" || job.mode === "Superscript") {
          const script = await this.script(result, job.mode === "Subscript" && await this.subscriptInlines(job.node), job.mode === "Subscript" ? "_(" : "^(", leading, trailing);
          result = script.text;
          breaks = 0;
          if (script.enclosed) leading = trailing = false;
        }
        if (job.mode === "wrap" && !(this.options.wrap === "none" || this.options.wrap === "preserve" || this.options.wrap === undefined && this.options.columns === undefined)) {
          if (Number.isFinite(this.context.limits.retainedBytes)) this.context.charge("retainedBytes", result.units * 4);
          if (Number.isFinite(this.context.limits.references) || Number.isFinite(this.context.limits.retainedBytes)) this.context.charge("references", result.units + 1);
          result = await this.text.wrap(result, this.options.columns ?? 72);
          if (Number.isFinite(this.context.limits.references) || Number.isFinite(this.context.limits.retainedBytes)) this.reserveJoin(result, await this.lineCount(result));
        }
        if (job.mode === "code" && result.units) {
          result = await this.text.trimFinalNewlines(result, true);
          if (Number.isFinite(this.context.limits.retainedBytes)) this.context.charge("retainedBytes", (result.units + (result.units + 1) * 4) * 2);
          result = await this.text.indent(result, "    ", "    ");
          if (Number.isFinite(this.context.limits.references) || Number.isFinite(this.context.limits.retainedBytes)) this.reserveJoin(result, await this.lineCount(result));
        }
        if (job.mode === "indent") {
          if (result.units || job.always) {
            if (Number.isFinite(this.context.limits.retainedBytes)) this.context.charge("retainedBytes", (result.units + (result.units + 1) * Math.max(job.first!.length, job.rest!.length)) * 2);
            result = await this.text.indent(result, job.first!, job.rest!);
            if (Number.isFinite(this.context.limits.references) || Number.isFinite(this.context.limits.retainedBytes)) this.reserveJoin(result, await this.lineCount(result));
          } else result = await this.text.from([job.empty ?? ""]);
        }
        if (job.mode === "surround") {
          const output = await this.text.from([job.first!, leading ? " " : ""]);
          await this.text.append(output, result);
          await this.text.append(output, await this.text.from([trailing && result.units ? " " : "", job.rest!]));
          result = output; leading = trailing = false; this.reserveJoin(result, 3);
        }
        if (job.mode === "tableCell") {
          for await (const chunk of this.text.chunks(result)) if (/[\n\r\t]/u.test(chunk)) {
            await this.storage.write(job.table!, new Uint8Array([1])); break;
          }
        }
        if (job.setCount !== undefined) count = job.setCount;
        continue;
      }
      if (job.op === "list" || job.op === "parts") {
        if (!job.stage) {
          job.text = emptyText(); job.count = 0; job.index = 0; job.breaks = 0;
          if (job.op === "list") {job.cursor = job.node + 32; job.end = (await this.tree.describe(job.node)).end;}
        } else {
          if (job.mode === "inline") {
            // Persist pending semantic separators in the job, never in literal
            // text. This also carries separators through empty nested wrappers.
            if (!job.text!.units) job.leading ||= leading;
            if (result.units) {
              if (job.text!.units && (job.trailing || leading) && !await this.lineBoundary(job.text!, true) && !await this.lineBoundary(result, false)) {
                this.context.charge("references", 1); job.breaks!++; job.count!++;
                await this.text.append(job.text!, await this.text.from([" "], true));
              }
              job.trailing = trailing;
            } else job.trailing ||= leading || trailing;
            this.context.charge("references", breaks); job.breaks! += breaks;
          }
          const include = job.byCount ? count > 0 : job.skip ? result.units > 0 : true;
          if (include) {
            const flattenedBlocks = job.mode === "block" && job.flatten;
            if (job.count && (!flattenedBlocks || job.index === 1 || job.previous === "content")) {
              const separator = job.mode === "block" ? job.flatten || job.previous === "Plain" ? "\n" : "\n\n" : job.sep!;
              await this.text.append(job.text!, await this.text.from([separator]));
            }
            await this.text.append(job.text!, result);
            job.count! += job.mode === "inline" ? result.units ? 1 : 0 : job.byCount ? count : 1;
            if (flattenedBlocks) job.previous = result.units ? "content" : "empty";
            else if (job.tag !== undefined) job.previous = job.tag;
          }
          job.index!++;
        }
        let child: Job | undefined;
        if (job.op === "parts") child = job.parts![job.index!];
        else if (job.cursor! < job.end!) {
          const node = job.cursor!, path = await this.path(job.path, `[${job.index}]`);
          job.cursor = (await this.tree.describe(node)).end;
          if (job.mode === "block") job.tag = await this.tag(node);
          child = {op: job.mode!, node, path, index: job.index!, ...(job.start === undefined ? {} : {start: job.start, style: job.style, delimiter: job.delimiter})};
        }
        if (child) {job.stage = 1; await this.push(job); await this.push({...child, table: job.table, flatten: job.flatten});}
        else {
          result = job.text!; count = job.count!;
          breaks = job.mode === "inline" ? job.breaks! : 0;
          leading = job.mode === "inline" && !!job.leading;
          trailing = job.mode === "inline" && !!job.trailing;
          if (!job.noJoin) this.reserveJoin(result, job.mode === "block" ? Math.max(0, count * 2 - 1) : count);
        }
        continue;
      }
      if (job.op === "blocks" || job.op === "inlines" || job.op === "rows") {
        await this.push({...this.list(job.node, job.path, job.op === "blocks" ? "block" : job.op === "inlines" ? "inline" : "row", job.op === "rows" ? "\n" : "", job.op === "blocks" && !job.flatten), noJoin: job.op === "rows", table: job.table, flatten: job.flatten});
        continue;
      }
      const part = async (op: string, index: number): Promise<Job> => ({op, node: await this.at(job.node, index), path: await this.path(job.path, `[${index}]`)});
      if (job.op === "caption") {
        const short = await part("inlines", 0);
        if ((await this.tree.describe(short.node)).kind !== "array") short.op = "empty";
        await this.push({...job, op: "parts", parts: [short, await part("blocks", 1)], sep: "\n\n", skip: true});
        continue;
      }
      if (job.op === "item") {
        if (job.flatten) {await this.push({...job, op: "blocks"}); continue;}
        const prefix = job.start === undefined ? "- " : plainListPrefix(job.start, job.index!, job.style!, job.delimiter!);
        await this.push({...this.post(job.node, job.path, "indent"), first: prefix, rest: " ".repeat(prefix.length), empty: prefix});
        await this.push({...job, op: "blocks"}); continue;
      }
      if (job.op === "definition") {
        const term = await part("term", 0), definitions = await part("definitions", 1);
        await this.push({...job, op: "parts", parts: [term, definitions], sep: job.flatten ? "" : "\n", byCount: true}); continue;
      }
      if (job.op === "term" || job.op === "definitionBody") {
        if (job.flatten) {
          if (job.op === "term") await this.push({...this.post(job.node, job.path, "surround"), first: "", rest: ": ", setCount: 1});
          await this.push({...job, op: job.op === "term" ? "inlines" : "blocks", flatten: job.op !== "term"}); continue;
        }
        await this.push({...this.post(job.node, job.path, job.op === "term" ? "count" : "indent"), first: "  ", rest: "  ", setCount: 1, always: job.op === "definitionBody"});
        await this.push({...job, op: job.op === "term" ? "inlines" : "blocks"}); continue;
      }
      if (job.op === "definitions") {await this.push({...this.list(job.node, job.path, "definitionBody", job.flatten ? "" : "\n"), noJoin: true, flatten: job.flatten}); continue;}
      if (job.op === "row") {
        await this.push({...this.post(job.node, job.path, "count"), setCount: 1});
        const cells = await part("cells", 1); await this.push({...this.list(cells.node, cells.path, "cell", job.flatten ? "" : "\t"), table: job.table, flatten: job.flatten}); continue;
      }
      if (job.op === "cell") {
        if (!job.flatten && (await this.number(await this.at(job.node, 2)) !== 1 || await this.number(await this.at(job.node, 3)) !== 1)) {
          await this.storage.write(job.table!, new Uint8Array([1]));
          if (!this.options.lossy) await this.fail(job.path, "Flattened cell span");
          this.context.report({code: "W_TABLE_LOSS", operation: "convert", format: "plain", location: await this.location(job.path), message: "Flattened cell span"});
        }
        if (!job.flatten) await this.push({...this.post(job.node, job.path, "tableCell"), table: job.table});
        await this.push({...await part("blocks", 4), flatten: job.flatten}); continue;
      }
      if (job.op === "body") {
        await this.push({...job, op: "parts", parts: [await part("rows", 2), await part("rows", 3)], sep: "\n", byCount: true, noJoin: true}); continue;
      }
      if (job.op === "tableRows") {
        const head = await part("head", 3), bodies = await part("bodies", 4), foot = await part("foot", 5);
        const rows = async (section: Job): Promise<Job> => ({op: "rows", node: await this.at(section.node, 1), path: await this.path(section.path, "[1]")});
        await this.push({...job, op: "parts", parts: [await rows(head), {...this.list(bodies.node, bodies.path, "body", "\n", false, true), noJoin: true}, await rows(foot)], sep: "\n", byCount: true, noJoin: true}); continue;
      }
      if (job.op === "block" || job.op === "inline") {
        leading = trailing = false;
        breaks = 0;
        const tag = await this.tag(job.node), content = await this.tree.property(job.node, "c");
        const cp = await this.path(job.path, ".c");
        const contentPart = async (op: string, index: number): Promise<Job> => ({op, node: await this.at(content!, index), path: await this.path(cp, `[${index}]`)});
        if (["Str", "Space", "SoftBreak", "LineBreak", "HorizontalRule"].includes(tag)) {
          leading = trailing = tag === "Space" || tag === "SoftBreak" && this.options.wrap !== "preserve";
          result = leading ? emptyText() : tag === "Str" ? await this.text.from(this.tree.scalarChunks(content!)) : await this.text.from([tag === "HorizontalRule" ? job.flatten ? "" : "-".repeat(72) : "\n"]);
          if (tag === "Str" && smallCaps) {
            if (Number.isFinite(this.context.limits.retainedBytes)) this.context.charge("retainedBytes", result.units * 6);
            const chunks = this.text.unicodeChunks(result);
            result = await this.text.from((async function* () {
              for await (const chunk of chunks) yield chunk.toUpperCase();
            })());
          }
          count = 1; continue;
        }
        if (tag === "SmallCaps") {
          smallCaps++;
          await this.push(this.post(job.node, job.path, "SmallCaps"));
          await this.push({op: "inlines", node: content!, path: cp}); continue;
        }
        if (tag === "Math" || tag === "Cite") await this.fail(job.path, tag === "Math" ? "Plain cannot preserve math meaning" : "Plain cannot resolve citation meaning");
        if (tag === "RawInline" || tag === "RawBlock") {
          if (!this.options.rawContent || this.options.rawContent === "reject") await this.fail(job.path, "Plain cannot interpret raw content; use an explicit rawContent source policy");
          this.context.report({code: "W_RAW_CONTENT", operation: "convert", format: "plain", location: await this.location(job.path), message: "Raw source retained verbatim; its meaning is unsupported"});
          result = await this.text.from(this.tree.scalarChunks(await this.at(content!, 1)));
          if (!result.units) result = await this.text.from([" "]);
          count = 1; continue;
        }
        if (tag === "Code" || tag === "CodeBlock") {
          if (tag === "CodeBlock" && !job.flatten) await this.push(this.post(job.node, job.path, "code"));
          await this.push(await contentPart("scalar", 1)); continue;
        }
        if (tag === "Strikeout") {
          if ((await this.tree.describe(content!)).children)
            await this.push({...this.post(job.node, job.path, "surround"), first: "~~", rest: "~~"});
          await this.push({op: "inlines", node: content!, path: cp}); continue;
        }
        if (tag === "Subscript" || tag === "Superscript") {
          await this.push(this.post(content!, cp, tag));
          await this.push({op: "inlines", node: content!, path: cp}); continue;
        }
        if (tag === "Quoted") {
          const double = await this.tag(await this.at(content!, 0)) === "DoubleQuote";
          await this.push({...this.post(job.node, job.path, "surround"), first: double ? "“" : "‘", rest: double ? "”" : "’"});
          await this.push(await contentPart("inlines", 1)); continue;
        }
        if (tag === "Image") {
          const alternate = await contentPart("inlines", 1);
          if ((await this.tree.describe(alternate.node)).children === 1) {
            const label = await this.at(alternate.node, 0);
            if (await this.tag(label) === "Str" && await this.tree.equalText((await this.tree.property(label, "c"))!, await this.at(await this.at(content!, 2), 0))) alternate.op = "empty";
          }
          await this.push({...this.post(job.node, job.path, "surround"), first: "[", rest: "]"});
          await this.push(alternate); continue;
        }
        if (tag === "Note") {
          await this.push({...this.post(job.node, job.path, "surround"), first: "[note: ", rest: "]"});
          await this.push({op: "blocks", node: content!, path: cp}); continue;
        }
        if (tag === "Link" || tag === "Span" || tag === "Header" || tag === "Div") {
          await this.push({...await contentPart(tag === "Div" ? "blocks" : "inlines", tag === "Header" ? 2 : 1), flatten: tag === "Div" && job.flatten}); continue;
        }
        if (tag === "Plain" || tag === "Para") {
          if (!job.flatten) await this.push(this.post(job.node, job.path, "wrap"));
          await this.push({op: "inlines", node: content!, path: cp}); continue;
        }
        if (tag === "BlockQuote") {
          if (!job.flatten) await this.push({...this.post(job.node, job.path, "indent"), first: "  ", rest: "  "});
          await this.push({op: "blocks", node: content!, path: cp, flatten: job.flatten}); continue;
        }
        if (tag === "LineBlock" || tag === "BulletList" || tag === "OrderedList" || tag === "DefinitionList") {
          const ordered = tag === "OrderedList", node = ordered ? await this.at(content!, 1) : content!, path = ordered ? await this.path(cp, "[1]") : cp;
          const list = this.list(node, path, tag === "LineBlock" ? "inlines" : tag === "DefinitionList" ? "definition" : "item", tag === "DefinitionList" ? "\n\n" : "\n");
          if (job.flatten) {
            list.flatten = tag !== "LineBlock";
            if (tag !== "LineBlock") list.sep = "";
            await this.push(list); continue;
          }
          if (ordered) {
            const spec = await this.at(content!, 0);
            list.start = await this.number(await this.at(spec, 0));
            list.style = await this.tag(await this.at(spec, 1));
            list.delimiter = await this.tag(await this.at(spec, 2));
          }
          if (list.mode === "item") for await (const item of this.tree.children(node)) {
            await this.context.cooperate();
            const first = item + 32, end = (await this.tree.describe(item)).end;
            if (first === end) continue;
            const tag = await this.tag(first);
            if (tag !== "Plain" && (tag !== "BulletList" && tag !== "OrderedList" || (await this.tree.describe(first)).end !== end)) {
              list.sep = "\n\n"; break;
            }
          }
          await this.push(list); continue;
        }
        if (tag === "Figure") {
          const body = await contentPart("blocks", 2), attr = await this.at(content!, 0);
          if (job.flatten) {await this.push({...body, flatten: true}); continue;}
          if ((await this.tree.describe(body.node)).children === 1) {
            const block = await this.at(body.node, 0);
            if (await this.tag(block) === "Plain") {
              const inlines = (await this.tree.property(block, "c"))!;
              if ((await this.tree.describe(inlines)).children === 1) {
                const image = await this.at(inlines, 0);
                if (await this.tag(image) === "Image") {
                  const imageAttr = await this.at((await this.tree.property(image, "c"))!, 0);
                  if (await this.tree.smallText(await this.at(imageAttr, 0), 1) === "" && await this.tree.smallText(await this.at(attr, 0), 1) === "" && !(await this.tree.describe(await this.at(attr, 1))).children && !(await this.tree.describe(await this.at(attr, 2))).children) {
                    const caption = await contentPart("caption", 1);
                    await this.push({...this.post(job.node, job.path, "surround"), first: "[", rest: "]"});
                    await this.push({op: "blocks", node: await this.at(caption.node, 1), path: await this.path(caption.path, "[1]"), flatten: true});
                    continue;
                  }
                }
              }
            }
          }
          await this.push(body); continue;
        }
        if (tag === "Table") {
          if (job.flatten) {await this.push({op: "tableRows", node: content!, path: cp, flatten: true}); continue;}
          const caption = await contentPart("caption", 1);
          const table = await this.storage.append(new Uint8Array(1));
          const body = {op: "tableRows", node: content!, path: cp, table};
          // Table always includes its rows after a nonempty caption, even if empty.
          await this.push({op: "table", node: content!, path: cp, table, parts: [body, caption], sep: "\n", skip: true}); continue;
        }
        await this.push({op: "inlines", node: content!, path: cp}); continue;
      }
      if (job.op === "table") {
        if (!job.stage) {await this.push({...job, stage: 1}); await this.push(job.parts![0]!);}
        else if (job.stage === 1) {await this.push({...job, stage: 2, text: result, count}); await this.push(job.parts![1]!);}
        else {
          if (!(await this.storage.read(job.table!, 1))[0]) {
            const specs = await this.at(job.node, 2), head = await this.at(await this.at(job.node, 3), 1);
            const laidOut = await layoutRetainedPlainTable(job.text!, specs, (await this.tree.describe(head)).children, job.count!, this.tree, this.text, this.storage, this.context);
            if (laidOut !== job.text!) job.count! += (await this.tree.describe(head)).children ? 1 : 0;
            job.text = laidOut;
          }
          this.reserveJoin(job.text!, job.count!);
          const parts = result.units ? 2 : 1;
          if (result.units) await this.text.append(result, await this.text.from(["\n"]));
          await this.text.append(result, job.text!); this.reserveJoin(result, parts); count = 1;
        }
        continue;
      }
      throw new Error(`Unknown retained plain job: ${job.op}`);
    }
    await this.text.append(result, await this.text.from(["\n"]));
    this.reserveJoin(result, 2);
    return result;
  }
}

export async function assertRetainedPlainMath(tree: BackedJson, order: Awaited<ReturnType<typeof backedJsonOrder>>, context: ExecutionContext): Promise<void> {
  for (const [key, prefix] of [["blocks", "$.blocks"], ["meta", "$.metadata"]] as const) {
    const root = (await tree.property(tree.rootPosition, key))!;
    let position = root, closing = false;
    while (position) {
      await context.cooperate();
      const header = await tree.describe(position);
      if (!closing) {
        if (header.kind === "object") {
          const tag = await tree.property(position, "t");
          if (tag !== undefined && await tree.smallText(tag, 4) === "Math") {
            let path = "";
            for (let child = position; child !== root;) {
              const parent = (await tree.describe(child)).parent, container = await tree.describe(parent);
              let index = 0;
              for await (const sibling of tree.children(parent)) {
                const item = await tree.describe(sibling);
                if (container.kind === "object" && item.kind === "key" && item.end === child) {
                  let key = ""; for await (const part of tree.scalarChunks(sibling)) key += part;
                  path = `.${key}${path}`; break;
                }
                if (container.kind === "array" && sibling === child) {path = `.${index}${path}`; break;}
                index++;
              }
              child = parent; await context.cooperate();
            }
            throw new PandocError("E_CAPABILITY", "convert", "Writer must explicitly preserve typed math source", undefined, prefix + path);
          }
        }
        if ((header.kind === "object" || header.kind === "array") && header.children) {
          position = header.kind === "object" ? await order.first(position) : position + 32;
          continue;
        }
      }
      if (position === root) break;
      const parent = await tree.describe(header.parent);
      const next = parent.kind === "object" && header.kind !== "key" ? await order.next(position, header.parent) : header.end < parent.end ? header.end : 0;
      if (next) {position = next; closing = false;}
      else {position = header.parent; closing = true;}
    }
  }
}

export async function writeRetainedPlain(tree: BackedJson, context: ExecutionContext, working: WorkingStorageOptions, options: ConversionOptions): Promise<void> {
  const storage = new PagedStorage({fs: working.fs, cwd: working.directory, env: {}, signal: context.signal ?? new AbortController().signal}, working.cacheBytes === undefined ? undefined : working.cacheBytes / 16384);
  const release = context.onClose(() => storage.close());
  let failure: {reason: unknown} | undefined;
  try {
    const writer = new PlainTape(tree, storage, context, options), result = await writer.render();
    const diagnostics = context.snapshotDiagnostics();
    if (options.failIfWarnings && diagnostics.length) {
      throw new PandocWarningsError("convert", diagnostics);
    }
    await reserveRetainedOutput(() => writer.text.unicodeChunks(result), context, options.eol);
    const chunks = async function* () {
      const encoder = new TextEncoder(); let pending = "";
      for await (const chunk of writer.text.chunks(result)) {
        let text = pending + chunk;
        const last = text.charCodeAt(text.length - 1), end = last >= 0xd800 && last <= 0xdbff ? text.length - 1 : text.length;
        pending = text.slice(end); text = text.slice(0, end);
        if (options.eol === "crlf") text = text.split("\n").join("\r\n");
        if (text) yield encoder.encode(text);
      }
      if (pending) yield encoder.encode(pending);
    };
    if (Number.isFinite(context.limits.outputBytes) && !Number.isFinite(context.limits.references) && !Number.isFinite(context.limits.retainedBytes)) {
      let length = 0; for await (const bytes of chunks()) {length += bytes.length; context.bound("outputBytes", length);}
    }
    await emitRetainedOutput(chunks(), context);
  } catch (reason) {failure = {reason};}
  try {await storage.close();} catch (reason) {failure ??= {reason};}
  finally {release();}
  if (failure) throw failure.reason;
}
