import { Budget } from "./budget.js";
import { boundedSort } from "./sort.js";

/** Fixed-memory cardinality registers and a deterministic uniform numeric sample. */
export class StatisticsSketch {
  private readonly registers = new Uint8Array(1024);
  private readonly sample: number[] = [];
  private count = 0;
  private random = 0x9e3779b9;
  constructor(private readonly budget: Budget) {}

  addBytes(bytes: Uint8Array): void {
    let hash = 2166136261;
    for (const byte of bytes) { this.budget.work(); hash = Math.imul(hash ^ byte, 16777619); }
    hash ^= hash >>> 16; hash = Math.imul(hash, 0x85ebca6b);
    hash ^= hash >>> 13; hash = Math.imul(hash, 0xc2b2ae35); hash ^= hash >>> 16;
    const index = hash & 1023;
    this.registers[index] = Math.max(this.registers[index]!, Math.clz32(hash >>> 10) - 9);
  }

  addNumber(value: number): void {
    this.budget.work(); this.count++;
    if (this.sample.length < 2048) { this.sample.push(value); return; }
    this.random ^= this.random << 13; this.random ^= this.random >>> 17; this.random ^= this.random << 5;
    const index = Math.floor((this.random >>> 0) / 0x100000000 * this.count);
    if (index < this.sample.length) this.sample[index] = value;
  }

  async results(): Promise<string[]> {
    let empty = 0, sum = 0;
    for (const rank of this.registers) { this.budget.work(); sum += 2 ** -rank; if (!rank) empty++; }
    let cardinality = 0.7213 / (1 + 1.079 / 1024) * 1024 ** 2 / sum;
    if (cardinality <= 2560 && empty) cardinality = 1024 * Math.log(1024 / empty);
    await boundedSort(this.sample, 8, this.budget, (a, b) => { this.budget.work(); return a - b; });
    return [String(Math.round(cardinality)), ...[0.25, 0.5, 0.75].map(p => {
      if (!this.sample.length) return "";
      const index = (this.sample.length - 1) * p, lower = Math.floor(index), fraction = index - lower;
      return String(this.sample[lower]! * (1 - fraction) + this.sample[Math.ceil(index)]! * fraction);
    })];
  }
}
