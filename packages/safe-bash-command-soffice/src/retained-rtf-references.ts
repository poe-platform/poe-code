import {IntegerTable, type PagedStorage} from "@poe-code/safe-fs/storage";
import {SpanMap} from "./retained-office-xml.js";
import {RetainedSpans} from "./retained-spans.js";
import type {SofficeSnapshot} from "./retained-input.js";
import type {RtfTextStep} from "./rtf-text.js";

/** A source-text index, independent of the evaluated PDF's changing offsets. */
export class RetainedRtfReferences {
  private readonly groups: IntegerTable;
  private readonly lists: IntegerTable;
  private readonly fonts: IntegerTable;
  private readonly starts: SpanMap;
  private readonly targets: SpanMap;
  private readonly names: RetainedSpans;
  private readonly text: RetainedSpans;
  private firstName = 0;
  private length = 0;
  private source: SofficeSnapshot | undefined;
  private target: SofficeSnapshot | undefined;
  private page = -1;
  private bytes = new Uint8Array();
  constructor(private readonly storage: PagedStorage, signal: AbortSignal) {
    this.fonts = new IntegerTable(storage);
    this.groups = new IntegerTable(storage); this.lists = new IntegerTable(storage);
    this.starts = new SpanMap(storage, signal); this.targets = new SpanMap(storage, signal);
    this.names = new RetainedSpans(storage, signal); this.text = new RetainedSpans(storage, signal);
  }
  async scan(step: RtfTextStep): Promise<number | undefined> {
    if (step.kind === "font-exists") return Number(await this.fonts.get(BigInt(step.index)) !== undefined);
    if (step.kind === "font-write") await this.fonts.set(BigInt(step.index), 1n);
    else if (step.kind === "group-read" || step.kind === "list-read") {
      const value = await (step.kind === "group-read" ? this.groups : this.lists).get(BigInt(step.index));
      return value === undefined ? undefined : Number(value);
    }
    if (step.kind === "group-write" || step.kind === "list-write")
      await (step.kind === "group-write" ? this.groups : this.lists).set(BigInt(step.index), BigInt(step.value));
    else if (step.kind === "reference-source") {
      const bytes = new Uint8Array(step.value.length * 2), view = new DataView(bytes.buffer);
      for (let i = 0; i < step.value.length; i++) view.setUint16(i * 2, step.value.charCodeAt(i), true);
      await this.text.add({position: await this.storage.append(bytes), size: bytes.length});
      this.length += step.value.length;
    } else if (step.kind === "bookmark-text") {
      const bytes = new TextEncoder().encode(step.value);
      await this.names.add({position: await this.storage.append(bytes), size: bytes.length});
    } else if (step.kind === "bookmark-end") {
      const name = await this.names.finish(this.firstName); this.firstName = this.names.count;
      if (step.start) await this.starts.set(name, {position: this.length, size: 0});
      else {
        const start = await this.starts.get(name);
        if (start) await this.targets.set(name, {position: start.position, size: this.length - start.position});
      }
    }
  }
  async finish(): Promise<void> {this.source = await this.text.finish();}
  async select(name: string): Promise<number> {
    const bytes = new TextEncoder().encode(name);
    this.target = await this.targets.get({position: await this.storage.append(bytes), size: bytes.length});
    this.page = -1;
    return this.target?.size ?? -1;
  }
  async character(index: number): Promise<number> {
    const at = this.source!.position + (this.target!.position + index) * 2;
    if (this.page < 0 || at < this.page || at + 2 > this.page + this.bytes.length) {
      this.page = at;
      this.bytes = new Uint8Array(await this.storage.read(at, Math.min(4096, (this.target!.size - index) * 2)));
    }
    return new DataView(this.bytes.buffer, this.bytes.byteOffset, this.bytes.byteLength).getUint16(at - this.page, true);
  }
}
