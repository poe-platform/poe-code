import {IntegerTable, type PagedStorage} from "@poe-code/safe-fs/storage";
import {RetainedDocxComments} from "./retained-docx-comments.js";
import {SpanMap} from "./retained-office-xml.js";
import {RetainedSpans} from "./retained-spans.js";
import type {SofficeSnapshot} from "./retained-input.js";
import type {RtfTextStep, RtfCommentDestination} from "./rtf-text.js";

/** Resolve forward range references after parsing; payloads stay in paged storage. */
export class RetainedRtfComments {
  private readonly definitions: SpanMap;
  private readonly events: IntegerTable;
  private readonly parts: RetainedSpans;
  private readonly paragraphs: RetainedSpans;
  private first = 0;
  private paragraphFirst = 0;
  private bodyFirst = 0;
  private paragraphsFirst = 0;
  private destination: RtfCommentDestination = "annotation";
  private author = {position: 0, size: 0};
  private initials = {position: 0, size: 0};
  private date = {position: 0, size: 0};
  private reference: SofficeSnapshot | undefined;
  private block = 0;
  private offset = 0;
  private count = 0;
  private id = 0;
  constructor(private readonly storage: PagedStorage, private readonly signal: AbortSignal, private readonly target: RetainedDocxComments) {
    this.definitions = new SpanMap(storage, signal); this.events = new IntegerTable(storage);
    this.parts = new RetainedSpans(storage, signal); this.paragraphs = new RetainedSpans(storage, signal);
  }
  private async event(block: number, offset: number, kind: number, key: SofficeSnapshot) {
    for (const [i, value] of [block, offset, kind, key.position, key.size].entries())
      await this.events.set(BigInt(this.count * 5 + i), BigInt(value));
    this.count++;
  }
  private async paragraph() {
    const span = await this.parts.finish(this.paragraphFirst), bytes = new Uint8Array(16), view = new DataView(bytes.buffer);
    view.setFloat64(0, span.position); view.setFloat64(8, span.size);
    await this.paragraphs.add({position: await this.storage.append(bytes), size: 16});
  }
  async step(step: Extract<RtfTextStep, {kind: "comment-destination" | "comment-text" | "comment-paragraph" | "comment-date"}>, block: number, offset: number) {
    if (step.kind === "comment-text") {
      const bytes = new TextEncoder().encode(step.value);
      await this.parts.add({position: await this.storage.append(bytes), size: bytes.length});
    } else if (step.kind === "comment-date") {
      const bytes = new TextEncoder().encode(step.value);
      this.date = {position: await this.storage.append(bytes), size: bytes.length};
    } else if (step.kind === "comment-paragraph") {
      await this.paragraph();
      await this.parts.add({position: await this.storage.append(Uint8Array.of(10)), size: 1});
      this.paragraphFirst = this.parts.count;
    } else if (step.active) {
      this.destination = step.destination; this.first = this.parts.count;
      if (step.destination === "annotation") {
        this.block = block; this.offset = offset; this.bodyFirst = this.paragraphFirst = this.parts.count;
        this.paragraphsFirst = this.paragraphs.count;
      }
    } else if (step.destination === "annotation") {
      await this.paragraph();
      const contents = await this.parts.finish(this.bodyFirst), paragraphs = await this.paragraphs.finish(this.paragraphsFirst);
      const bytes = new Uint8Array(88), view = new DataView(bytes.buffer);
      [contents.position, contents.size, this.author.position, this.author.size, this.date.position, this.date.size,
        this.initials.position, this.initials.size, paragraphs.position, paragraphs.size, this.id++].forEach((value, i) => view.setFloat64(i * 8, value));
      const definition = {position: await this.storage.append(bytes), size: 88};
      if (this.reference) await this.definitions.set(this.reference, definition);
      else await this.event(this.block, this.offset, 0, definition);
      this.author = this.initials = this.date = {position: 0, size: 0}; this.reference = undefined;
    } else {
      const span = await this.parts.finish(this.first);
      if (this.destination === "atnauthor") this.author = span;
      else if (this.destination === "atnid") this.initials = span;
      else if (this.destination === "atnref") {this.reference = span; this.bodyFirst = this.paragraphFirst = this.parts.count;}
      else await this.event(block, offset, this.destination === "atrfstart" ? 1 : 2, span);
      this.destination = "annotation";
    }
  }
  async finish() {
    let block = -1, first = 0;
    const marks = new RetainedSpans(this.storage, this.signal);
    for (let event = 0; event < this.count; event++) {
      this.signal.throwIfAborted();
      const row = BigInt(event * 5), nextBlock = Number(await this.events.get(row));
      if (nextBlock !== block) {
        if (block >= 0) await this.target.attach(block, await marks.finish(first), 0, Number.MAX_SAFE_INTEGER);
        block = nextBlock; first = marks.count;
      }
      const kind = Number(await this.events.get(row + 2n)), key = {position: Number(await this.events.get(row + 3n)), size: Number(await this.events.get(row + 4n))};
      const definition = kind ? await this.definitions.get(key) : key;
      if (!definition) continue;
      const bytes = new Uint8Array(104), view = new DataView(bytes.buffer);
      view.setFloat64(0, Number(await this.events.get(row + 1n))); view.setFloat64(96, kind);
      bytes.set(await this.storage.read(definition.position, 88), 8);
      await marks.add({position: await this.storage.append(bytes), size: 104});
    }
    if (block >= 0) await this.target.attach(block, await marks.finish(first), 0, Number.MAX_SAFE_INTEGER);
  }
}
