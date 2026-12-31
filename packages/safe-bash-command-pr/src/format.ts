import { decodeFoldUnit, portableWidth } from "safe-bash-command-fold";
import { Budget, PrError, PrReadError, bytes } from "./internal.js";
import { Lifecycle, Reader } from "./io.js";
import type { Options } from "./options.js";

interface StoredLine { text: string; end: number }
interface Column {
  reader: Reader;
  status: "open" | "held" | "feed" | "closed";
  full: boolean;
  numbered: boolean;
  start: number;
  lines: StoredLine[];
  current: number;
  remaining: number;
}

export class Formatter {
  private readonly budget: Budget;
  private readonly body: number;
  private readonly columnWidth: number;
  private readonly numberWidth: number;
  private readonly store: boolean;
  private columns: Column[] = [];
  private lineNumber: number;
  private pageNumber = 1;
  private inputPosition = 0;
  private outputPosition = 0;
  private spaces = 0;
  private separators = 0;
  private padding = 0;
  private vertical = false;
  private empty = true;
  private alignEmpty = false;
  private feedOnly = false;
  private printFeed = false;
  private needHeader = false;
  private storing = false;
  private stored = "";
  private rendered = "";
  private pageRetained = 0;
  private renderingBytes = 0;

  constructor(private readonly options: Options, private readonly lifecycle: Lifecycle, count: number) {
    this.budget = lifecycle.budget;
    if (options.length <= 10) { options.extremities = false; options.keepFF = true; }
    this.body = Math.max(1, Math.floor((options.extremities ? options.length - 10 : options.length) / (options.doubleSpace ? 2 : 1)));
    options.columns = options.merge ? count : options.columns;
    if (options.columns > 1) {
      if (!options.useSeparator) { options.useSeparator = true; options.separator = options.join ? "\t" : " "; }
      else if (!options.join && options.separator === "\t") options.separator = " ";
      options.truncate = true;
      // Only tab-separated joined columns preserve input tabs by default.
      if (!options.join || options.separator !== "\t") options.expand = true;
      options.tabify = true;
    }
    if (options.join) options.truncate = false;
    this.numberWidth = options.numberSeparator === "\t" ? options.digits + 8 - options.digits % 8 : options.digits + 1;
    this.columnWidth = Math.trunc((options.width - (options.merge && options.numbered ? this.numberWidth : 0) - (options.columns - 1) * options.separator.length) / options.columns);
    if (this.columnWidth < 1) throw new PrError("page width too narrow");
    this.store = options.columns > 1 && !options.merge && !options.across;
    this.lineNumber = 1;
    lifecycle.cleanup(async () => {
      this.budget.retain(-this.pageRetained - this.rendered.length * 2);
      this.pageRetained = 0;
      this.rendered = "";
      this.columns = [];
    });
  }

  private append(value: string): void {
    this.budget.charge(value.length);
    if (this.pageNumber < this.options.firstPage) return;
    this.budget.admitOutput(this.rendered.length + value.length);
    this.budget.retain(value.length * 2);
    this.rendered += value;
  }
  private repeat(value: string, count: number, construction = false): string {
    this.budget.admitString(value.length * count);
    if (!construction && this.pageNumber >= this.options.firstPage) this.budget.admitOutput(this.rendered.length + value.length * count);
    if (construction) this.budget.charge(value.length * count);
    return value.repeat(count);
  }
  private async flush(): Promise<void> {
    const p = this.flushSyncOrAsync();
    if (p) await p;
  }
  private flushSyncOrAsync(): void | Promise<void> {
    const text = this.rendered;
    if (!text) return;
    this.rendered = "";
    this.budget.retain(-text.length * 2);
    return this.lifecycle.writeSyncOrAsync(text, false, this.renderingBytes + this.pageRetained);
  }
  private white(): void {
    let position = this.outputPosition;
    const goal = position + this.spaces;
    this.budget.check(Math.max(0, this.spaces), this.budget.limits.maxBufferedBytes, "horizontal padding");
    while (goal - position > 1) {
      const next = position + this.options.outputTabWidth - position % this.options.outputTabWidth;
      if (next > goal) break;
      this.append(this.options.outputTab);
      position = next;
    }
    if (goal > position) this.append(this.repeat(" ", goal - position));
    this.outputPosition = goal;
    this.spaces = 0;
  }
  private pad(position: number): void {
    if (this.options.tabify) this.spaces = position - this.outputPosition;
    else {
      if (position > this.outputPosition) this.append(this.repeat(" ", position - this.outputPosition));
      this.outputPosition = position;
    }
  }
  private separator(): void {
    if (this.separators <= 0) { if (this.spaces > 0) this.white(); return; }
    let offset = 0;
    for (; this.separators > 0; this.separators--) {
      while (offset < this.options.separator.length) {
        const character = this.options.separator[offset++]!;
        if (character === " ") this.spaces++;
        else { if (this.spaces > 0) this.white(); this.append(character); this.outputPosition++; }
      }
      if (this.spaces > 0) this.white();
    }
  }
  private character(character: string): void {
    if (this.storing) {
      this.budget.charge(character.length);
      this.budget.retain(character.length * 2);
      this.pageRetained += character.length * 2;
      this.stored += character;
      return;
    }
    if (this.options.tabify) {
      if (character === " ") { this.spaces++; return; }
      if (this.spaces > 0) this.white();
      if (character >= " " && character <= "~") this.outputPosition++;
      else if (character === "\b") this.outputPosition--;
    }
    this.append(character);
  }
  private number(column: Column): void {
    this.budget.admitString(this.options.digits);
    const text = String(this.lineNumber).padStart(this.options.digits, " ").slice(-this.options.digits);
    // GNU pr increments a signed 32-bit line counter.
    this.lineNumber = (this.lineNumber + 1) | 0;
    for (const character of text) this.character(character);
    if (this.columns.length > 1 && this.options.numberSeparator === "\t") {
      for (let count = this.numberWidth - this.options.digits; count > 0; count--) this.character(" ");
    } else {
      this.character(this.options.numberSeparator);
      if (this.columns.length === 1 && this.options.numberSeparator === "\t") this.outputPosition += this.options.outputTabWidth - this.outputPosition % this.options.outputTabWidth;
    }
    if (this.options.truncate && !this.options.merge) this.inputPosition += this.numberWidth;
    this.budget.charge(column.numbered ? 1 : 0);
  }
  private align(column: Column): void {
    this.padding = column.start;
    if (this.options.separator.length < this.padding) { this.pad(this.padding - this.options.separator.length); this.padding = 0; }
    if (this.options.useSeparator) this.separator();
    // Form-feed padding counts as a numbered row only on printed pages.
    if (column.numbered && (column.status !== "held" || this.pageNumber >= this.options.firstPage)) this.number(column);
  }
  private clump(byte: number): string {
    const character = String.fromCharCode(byte);
    let width: number;
    let text = character;
    if (character === this.options.inputTab || byte === 9) {
      const tab = character === this.options.inputTab ? this.options.inputTabWidth : 8;
      width = tab - this.inputPosition % tab;
      if (this.options.expand) text = this.repeat(" ", width, true);
    } else if (byte < 32 || byte > 126) {
      if (this.options.octal || this.options.control && byte >= 128) { text = `\\${byte.toString(8).padStart(3, "0")}`; width = 4; }
      else if (this.options.control) { text = `^${String.fromCharCode(byte ^ 64)}`; width = 2; }
      else width = byte === 8 ? -1 : 0;
    } else width = 1;
    if (width < 0 && this.inputPosition === 0) return "";
    this.inputPosition = Math.max(0, this.inputPosition + width);
    return text;
  }
  private close(column: Column): void {
    for (const current of this.options.merge ? [column] : this.columns) {
      current.status = "closed";
      if (!current.lines.length) current.remaining = 0;
    }
  }
  private hold(column: Column): void {
    for (const current of this.options.merge ? [column] : this.columns) current.status = this.store ? "feed" : "held";
    column.remaining = 0;
  }
  private async feed(column: Column): Promise<void> {
    const r = column.reader.get();
    const next = typeof r === "number" ? r : await r;
    if (next !== 10) column.reader.unget(next);
    this.hold(column);
  }
  private async rest(column: Column): Promise<void> {
    const p = this.restSyncOrAsync(column);
    if (p) await p;
  }
  private restSyncOrAsync(column: Column): void | Promise<void> {
    for (;;) {
      const r = column.reader.get();
      if (typeof r !== "number") return this.restSlow(column, r);
      if (r === 10) return;
      if (r === 12) return this.feed(column).then(() => { if (this.options.keepFF) this.printFeed = true; });
      if (r < 0) { this.close(column); return; }
    }
  }
  private async restSlow(column: Column, firstPending: number | Promise<number>): Promise<void> {
    const firstByte = await firstPending;
    if (firstByte === 10) return;
    if (firstByte === 12) { await this.feed(column); if (this.options.keepFF) this.printFeed = true; return; }
    if (firstByte < 0) { this.close(column); return; }
    for (;;) {
      const r = column.reader.get();
      const byte = typeof r === "number" ? r : await r;
      if (byte === 10) return;
      if (byte === 12) { await this.feed(column); if (this.options.keepFF) this.printFeed = true; return; }
      if (byte < 0) { this.close(column); return; }
    }
  }
  private header(date: string, name: string): void {
    const { env } = this.budget.context;
    const ctype = env.LC_ALL || env.LC_CTYPE || env.LANG || "C";
    this.outputPosition = 0;
    this.pad(this.options.margin);
    this.white();
    const width = (text: string): number => {
      this.budget.charge(text.length);
      let result = 0;
      if (ctype === "C" || ctype === "POSIX") {
        for (const character of text) if (character >= " " && character !== "\x7f") result++;
        return result;
      }
      this.budget.retain(text.length);
      try {
        const encoded = bytes(text);
        for (let offset = 0; offset < encoded.length;) {
          const unit = decodeFoldUnit(encoded, offset, encoded.length - offset, true)!;
          result += unit.valid ? Math.max(0, portableWidth(unit.cp)) : 1;
          offset += unit.length;
        }
        return result;
      } finally { this.budget.retain(-text.length); }
    };
    const page = `Page ${this.pageNumber}`;
    const available = Math.max(0, this.options.width - width(date) - width(name) - width(page));
    const left = Math.floor(available / 2);
    const length = 5 + this.options.margin + date.length + name.length + page.length + Math.max(1, left) + Math.max(1, available - left);
    this.budget.admitString(length);
    if (this.pageNumber >= this.options.firstPage) this.budget.admitOutput(this.rendered.length + length);
    this.append(`\n\n${this.repeat(" ", this.options.margin)}${date}${this.repeat(" ", Math.max(1, left))}${name}${this.repeat(" ", Math.max(1, available - left))}${page}\n\n\n`);
    this.needHeader = false;
    this.outputPosition = 0;
  }
  private async read(column: Column, date: string, name: string): Promise<void> {
    const p = this.readSyncOrAsync(column, date, name);
    if (p) await p;
  }
  private readSyncOrAsync(column: Column, date: string, name: string): void | Promise<void> {
    const r0 = column.reader.get();
    if (typeof r0 === "number" && r0 !== 12) {
      column.full = false;
      if (r0 < 0) { this.close(column); return; }
      let clump = r0 === 10 ? "" : this.clump(r0);
      if (this.options.truncate && this.inputPosition > this.columnWidth) {
        this.inputPosition = 0;
        return this.restSyncOrAsync(column);
      }
      if (!this.storing) {
        this.vertical = true;
        if (this.needHeader && !this.store) this.header(date, name);
        if (this.options.merge && this.alignEmpty) {
          const pending = this.separators;
          this.separators = 0;
          for (let index = 0; index < pending; index++) { this.align(this.columns[index]!); this.separators++; }
          this.padding = column.start;
          this.spaces = this.options.truncate ? this.columnWidth : 0;
          this.alignEmpty = false;
        }
        if (this.options.separator.length < this.padding) { this.pad(this.padding - this.options.separator.length); this.padding = 0; }
        if (this.options.useSeparator) this.separator();
      }
      if (column.numbered) this.number(column);
      this.empty = false;
      if (r0 === 10) return;
      for (let i = 0; i < clump.length; i++) this.character(clump[i]!);
      for (;;) {
        if (!this.storing && this.rendered.length >= 8192) {
          const pending = this.flushSyncOrAsync();
          if (pending) return pending.then(() => this.readRemainderSlow(column, column.reader.get()));
        }
        const rn = column.reader.get();
        if (typeof rn !== "number") return this.readRemainderSlow(column, rn);
        if (rn === 10) return;
        if (rn === 12) return this.feed(column).then(() => { if (this.options.keepFF) this.printFeed = true; });
        if (rn < 0) { this.close(column); return; }
        const previous = this.inputPosition;
        clump = this.clump(rn);
        if (this.options.truncate && this.inputPosition > this.columnWidth) {
          this.inputPosition = previous;
          return this.restSyncOrAsync(column);
        }
        for (let i = 0; i < clump.length; i++) this.character(clump[i]!);
      }
    }
    return this.readSlow(column, date, name, r0);
  }
  private async readRemainderSlow(column: Column, firstPending: number | Promise<number>): Promise<void> {
    let byte = await firstPending;
    for (;;) {
      if (byte === 10) return;
      if (byte === 12) { await this.feed(column); if (this.options.keepFF) this.printFeed = true; return; }
      if (byte < 0) { this.close(column); return; }
      const previous = this.inputPosition;
      const clump = this.clump(byte);
      if (this.options.truncate && this.inputPosition > this.columnWidth) { this.inputPosition = previous; await this.rest(column); return; }
      for (let i = 0; i < clump.length; i++) this.character(clump[i]!);
      if (!this.storing && this.rendered.length >= 8192) await this.flush();
      const rn = column.reader.get();
      byte = typeof rn === "number" ? rn : await rn;
    }
  }
  private async readSlow(column: Column, date: string, name: string, r0: number | Promise<number>): Promise<void> {
    let byte = typeof r0 === "number" ? r0 : await r0;
    if (byte === 12 && column.full) {
      const r1 = column.reader.get();
      byte = typeof r1 === "number" ? r1 : await r1;
      if (byte === 10) {
        const r2 = column.reader.get();
        byte = typeof r2 === "number" ? r2 : await r2;
      }
    }
    column.full = false;
    if (byte === 12) {
      await this.feed(column);
      this.feedOnly = true;
      if (this.needHeader && !this.store) { this.vertical = true; this.header(date, name); }
      else if (this.options.keepFF) this.printFeed = true;
      return;
    }
    if (byte < 0) { this.close(column); return; }
    let clump = byte === 10 ? "" : this.clump(byte);
    if (this.options.truncate && this.inputPosition > this.columnWidth) { this.inputPosition = 0; await this.rest(column); return; }
    if (!this.storing) {
      this.vertical = true;
      if (this.needHeader && !this.store) this.header(date, name);
      if (this.options.merge && this.alignEmpty) {
        const pending = this.separators;
        this.separators = 0;
        for (let index = 0; index < pending; index++) { this.align(this.columns[index]!); this.separators++; }
        this.padding = column.start;
        this.spaces = this.options.truncate ? this.columnWidth : 0;
        this.alignEmpty = false;
      }
      if (this.options.separator.length < this.padding) { this.pad(this.padding - this.options.separator.length); this.padding = 0; }
      if (this.options.useSeparator) this.separator();
    }
    if (column.numbered) this.number(column);
    this.empty = false;
    if (byte === 10) return;
    for (const character of clump) this.character(character);
    for (;;) {
      const rn = column.reader.get();
      byte = typeof rn === "number" ? rn : await rn;
      if (byte === 10) return;
      if (byte === 12) { await this.feed(column); if (this.options.keepFF) this.printFeed = true; return; }
      if (byte < 0) { this.close(column); return; }
      const previous = this.inputPosition;
      clump = this.clump(byte);
      if (this.options.truncate && this.inputPosition > this.columnWidth) { this.inputPosition = previous; await this.rest(column); return; }
      for (const character of clump) this.character(character);
      if (!this.storing && this.rendered.length >= 8192) await this.flush();
    }
  }
  private ready(): boolean {
    return this.columns.some(column => column.status === "open" || column.status === "feed" || this.store && column.remaining > 0 && column.lines.length > 0);
  }
  private pageWarning(): string | undefined {
    // EOF must be discovered while skipping, not while reading the selected page.
    if (this.pageNumber < this.options.firstPage && this.columns.every(column => column.status === "closed")) {
      return `pr: starting page number ${this.options.firstPage} exceeds page count ${this.pageNumber}\n`;
    }
    return undefined;
  }
  private async storePage(date: string, name: string): Promise<void> {
    // The next page can retain arbitrarily long lines before producing output.
    if (this.lifecycle.hasPendingStdout()) await this.lifecycle.flush();
    this.budget.retain(-this.pageRetained);
    this.pageRetained = 0;
    const lines: StoredLine[] = [];
    this.storing = true;
    for (const column of this.columns) { column.lines = []; column.current = 0; }
    try {
      for (const column of this.columns) {
        for (let count = 0; count < this.body && column.status === "open"; count++) {
          this.stored = "";
          this.inputPosition = 0;
          const rp = this.readSyncOrAsync(column, date, name);
          if (rp) await rp;
          if (column.status === "open" || this.stored.length) {
            this.budget.retain(32);
            this.pageRetained += 32;
            lines.push({ text: this.stored, end: this.inputPosition });
          }
        }
      }
    } finally { this.storing = false; }
    let start = 0;
    for (let index = 0; index < this.columns.length; index++) {
      const column = this.columns[index]!;
      const count = Math.floor(lines.length / this.columns.length) + (index < lines.length % this.columns.length ? 1 : 0);
      column.lines = lines.slice(start, start + count);
      column.remaining = count;
      start += count;
    }
  }
  private storedLine(column: Column, date: string, name: string): void {
    this.vertical = true;
    if (this.needHeader) this.header(date, name);
    if (column.status === "feed") {
      for (const current of this.columns) current.status = "held";
      if (this.columns[0]!.remaining <= 0) { if (!this.options.extremities) this.vertical = false; return; }
    }
    const line = column.lines[column.current++];
    if (!line) return;
    if (this.options.separator.length < this.padding) { this.pad(this.padding - this.options.separator.length); this.padding = 0; }
    if (this.options.useSeparator) this.separator();
    for (const character of line.text) this.character(character);
    if (this.spaces === 0) {
      this.outputPosition = column.start + line.end;
      if (column.start - this.options.separator.length === this.options.margin) this.outputPosition -= this.options.separator.length;
    }
  }
  runSync(readers: Reader[], date: string, name: string): boolean {
    const count = this.options.merge ? readers.length : this.options.columns;
    for (let index = 0; index < count; index++) {
      const start = index === 0 ? this.options.margin + this.options.separator.length : this.options.truncate
        ? this.options.margin + index * (this.columnWidth + this.options.separator.length) + (this.options.merge && this.options.numbered ? this.numberWidth : 0) : 0;
      this.columns.push({ reader: readers[this.options.merge ? index : 0]!, status: "open", full: false,
        numbered: this.options.numbered && (!this.options.merge || index === 0), start,
        lines: [], current: 0, remaining: 0 });
    }
    while (this.pageNumber <= this.options.lastPage) {
      // Apply -N before buffering the first selected page, including vertical columns.
      if (this.pageNumber === this.options.firstPage && this.options.startNumber !== undefined) this.lineNumber = this.options.startNumber;
      if (this.store) {
        this.budget.retain(-this.pageRetained);
        this.pageRetained = 0;
        const lines: StoredLine[] = [];
        this.storing = true;
        for (const column of this.columns) { column.lines = []; column.current = 0; }
        try {
          for (const column of this.columns) {
            for (let c = 0; c < this.body && column.status === "open"; c++) {
              this.stored = "";
              this.inputPosition = 0;
              const rp = this.readSyncOrAsync(column, date, name);
              if (rp) return false;
              if (column.status === "open" || this.stored.length) {
                this.budget.retain(32);
                this.pageRetained += 32;
                lines.push({ text: this.stored, end: this.inputPosition });
              }
            }
          }
        } finally { this.storing = false; }
        let start = 0;
        for (let index = 0; index < this.columns.length; index++) {
          const column = this.columns[index]!;
          const cnt = Math.floor(lines.length / this.columns.length) + (index < lines.length % this.columns.length ? 1 : 0);
          column.lines = lines.slice(start, start + cnt);
          column.remaining = cnt;
          start += cnt;
        }
      } else {
        for (const column of this.columns) column.remaining = column.status === "open" ? this.body : 0;
      }
      if (!this.ready()) break;
      this.budget.page();
      this.needHeader = this.options.extremities;
      let printed = false;
      let left = this.body * (this.options.doubleSpace ? 2 : 1);
      // Clipped lines consume column slots without consuming output rows.
      while (left > 0 && this.ready() && this.columns.some(column => column.remaining > 0 || column.status === "feed")) {
        this.outputPosition = 0; this.spaces = 0; this.separators = 0; this.vertical = false; this.alignEmpty = false; this.empty = true;
        for (const column of this.columns) {
          this.budget.charge();
          this.inputPosition = 0;
          if (column.remaining > 0 || column.status === "feed") {
            this.feedOnly = false;
            this.padding = column.start;
            if (this.store) this.storedLine(column, date, name);
            else {
              const rp = this.readSyncOrAsync(column, date, name);
              if (rp) return false;
            }
            printed ||= this.vertical;
            column.remaining--;
            if (column.remaining <= 0 && !this.ready()) break;
            if (this.options.merge && column.status !== "open") {
              if (this.empty) this.alignEmpty = true;
              else if (column.status === "closed" || this.feedOnly) this.align(column);
            }
          } else if (this.options.merge) { if (this.empty) this.alignEmpty = true; else this.align(column); }
          if (this.options.useSeparator) this.separators++;
        }
        if (this.vertical) { this.append("\n"); left--; }
        if (!this.ready() && !this.options.extremities) { if (this.flushSyncOrAsync()) return false; break; }
        if (this.options.doubleSpace && printed) { this.append("\n"); left--; }
        if (this.flushSyncOrAsync()) return false;
      }
      if (left === 0) for (const column of this.columns) if (column.status === "open") column.full = true;
      if (printed && this.options.extremities) this.append(this.options.formFeed ? "\f" : this.repeat("\n", left + 5));
      else if (this.options.keepFF && this.printFeed) { this.append("\f"); this.printFeed = false; }
      if (this.flushSyncOrAsync()) return false;
      if (this.columns.every(column => column.status === "closed")) break;
      this.pageNumber++;
      for (const column of this.columns) if (column.status === "held") column.status = "open";
    }
    // The synchronous evaluator only returns stdout; diagnostics require execution.
    return this.pageWarning() === undefined;
  }
  async run(readers: Reader[], date: string, name: string): Promise<void> {
    // Leave room for the next 8 KiB rendering fragment, its final input clump,
    // column alignment/numbering, and page decorations. Small allowances still
    // admit individual rows; queued stdout must not cause a false refusal.
    const o = this.options;
    this.renderingBytes = 2 * (8192 + o.inputTabWidth + o.margin + o.width
      + o.columns * (o.digits + 8 + o.separator.length) + o.length + date.length + name.length + 64);
    const count = this.options.merge ? readers.length : this.options.columns;
    for (let index = 0; index < count; index++) {
      const start = index === 0 ? this.options.margin + this.options.separator.length : this.options.truncate
        ? this.options.margin + index * (this.columnWidth + this.options.separator.length) + (this.options.merge && this.options.numbered ? this.numberWidth : 0) : 0;
      this.columns.push({ reader: readers[this.options.merge ? index : 0]!, status: "open", full: false,
        numbered: this.options.numbered && (!this.options.merge || index === 0), start,
        lines: [], current: 0, remaining: 0 });
    }
    try {
      await this.pages(date, name);
      const warning = this.pageWarning();
      if (warning) await this.lifecycle.write(warning, true);
      await this.lifecycle.flush();
    }
    catch (error) { if (error instanceof PrReadError) { await this.flush(); await this.lifecycle.flush(); } throw error; }
  }
  private async pages(date: string, name: string): Promise<void> {
    while (this.pageNumber <= this.options.lastPage) {
      // Apply -N before buffering the first selected page, including vertical columns.
      if (this.pageNumber === this.options.firstPage && this.options.startNumber !== undefined) this.lineNumber = this.options.startNumber;
      if (this.store) await this.storePage(date, name);
      else for (const column of this.columns) column.remaining = column.status === "open" ? this.body : 0;
      if (!this.ready()) return;
      this.budget.page();
      this.needHeader = this.options.extremities;
      let printed = false;
      let left = this.body * (this.options.doubleSpace ? 2 : 1);
      // Clipped lines consume column slots without consuming output rows.
      while (left > 0 && this.ready() && this.columns.some(column => column.remaining > 0 || column.status === "feed")) {
        this.outputPosition = 0; this.spaces = 0; this.separators = 0; this.vertical = false; this.alignEmpty = false; this.empty = true;
        for (const column of this.columns) {
          this.budget.charge();
          this.inputPosition = 0;
          if (column.remaining > 0 || column.status === "feed") {
            this.feedOnly = false;
            this.padding = column.start;
            if (this.store) this.storedLine(column, date, name);
            else {
              const rp = this.readSyncOrAsync(column, date, name);
              if (rp) await rp;
            }
            printed ||= this.vertical;
            column.remaining--;
            if (column.remaining <= 0 && !this.ready()) break;
            if (this.options.merge && column.status !== "open") {
              if (this.empty) this.alignEmpty = true;
              else if (column.status === "closed" || this.feedOnly) this.align(column);
            }
          } else if (this.options.merge) { if (this.empty) this.alignEmpty = true; else this.align(column); }
          if (this.options.useSeparator) this.separators++;
        }
        if (this.vertical) { this.append("\n"); left--; }
        if (!this.ready() && !this.options.extremities) { const fp = this.flushSyncOrAsync(); if (fp) await fp; break; }
        if (this.options.doubleSpace && printed) { this.append("\n"); left--; }
        const fp = this.flushSyncOrAsync();
        if (fp) await fp;
      }
      if (left === 0) for (const column of this.columns) if (column.status === "open") column.full = true;
      if (printed && this.options.extremities) this.append(this.options.formFeed ? "\f" : this.repeat("\n", left + 5));
      else if (this.options.keepFF && this.printFeed) { this.append("\f"); this.printFeed = false; }
      await this.flush();
      if (this.columns.every(column => column.status === "closed")) return;
      this.pageNumber++;
      for (const column of this.columns) if (column.status === "held") column.status = "open";
    }
  }
}
