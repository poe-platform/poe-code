import type { Descriptor } from "./runtime.js";

type Slot = { descriptor: Descriptor; revision: number; order: number };
type Page = { revision: number; slots: Map<number, Slot> };

/** Shell descriptors are bounded to 0..255. Share untouched pages across IO scopes. */
export class DescriptorTable implements ReadonlyMap<number, Descriptor> {
  private readonly pages: Map<number, Page>;
  private writable = 0;
  size = 0;
  version = 0;
  readonly [Symbol.toStringTag] = "DescriptorTable";

  constructor(source?: ReadonlyMap<number, Descriptor>) {
    if (source instanceof DescriptorTable) {
      this.pages = new Map(source.pages);
      source.writable = 0;
      this.size = source.size;
      this.version = source.version;
    } else {
      this.pages = new Map();
      if (source) for (const [number, descriptor] of source) this.set(number, descriptor);
    }
  }

  get(number: number): Descriptor | undefined {
    return this.pages.get(number >>> 4)?.slots.get(number)?.descriptor;
  }

  has(number: number): boolean {
    return this.pages.get(number >>> 4)?.slots.has(number) ?? false;
  }

  revision(number: number): number | undefined {
    return this.pages.get(number >>> 4)?.slots.get(number)?.revision;
  }

  private writePage(number: number): Page {
    const index = number >>> 4;
    let page = this.pages.get(index);
    if (!(this.writable & (1 << index))) {
      page = { revision: this.version, slots: new Map(page?.slots) };
      this.pages.set(index, page);
      this.writable |= 1 << index;
    }
    return page!;
  }

  set(number: number, descriptor: Descriptor): this {
    const page = this.writePage(number);
    if (!page.slots.has(number)) this.size++;
    page.revision = ++this.version;
    page.slots.set(number, { descriptor, revision: this.version, order: page.slots.get(number)?.order ?? this.version });
    return this;
  }

  delete(number: number): boolean {
    if (!this.has(number)) return false;
    const page = this.writePage(number);
    page.slots.delete(number);
    page.revision = ++this.version;
    this.size--;
    return true;
  }

  *updatedSince(version: number): MapIterator<[number, Descriptor]> {
    const changed: [number, Slot][] = [];
    for (const page of this.pages.values()) {
      if (page.revision <= version) continue;
      for (const entry of page.slots) {
        if (entry[1].revision > version) changed.push(entry);
      }
    }
    // Preserve Map insertion order for acquisition and cleanup across pages.
    changed.sort((left, right) => left[1].order - right[1].order);
    for (const [number, slot] of changed) yield [number, slot.descriptor];
  }

  entries(): MapIterator<[number, Descriptor]> {
    return this.updatedSince(0);
  }

  [Symbol.iterator](): MapIterator<[number, Descriptor]> {
    return this.entries();
  }

  *keys(): MapIterator<number> {
    for (const [number] of this) yield number;
  }

  *values(): MapIterator<Descriptor> {
    for (const [, descriptor] of this) yield descriptor;
  }

  forEach(callback: (value: Descriptor, key: number, map: ReadonlyMap<number, Descriptor>) => void, thisArg?: unknown): void {
    for (const [number, descriptor] of this) callback.call(thisArg, descriptor, number, this);
  }
}
