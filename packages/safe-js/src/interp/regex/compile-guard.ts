import {
  REGEX_COMPILE_LIMITS,
  SandboxError,
  type CompileOwner,
  type CompileTicket
} from "../budget.js";
import type { RegexNode, RegexPattern } from "./parse.js";

type CompiledData = Readonly<{ units: number; ticket: CompileTicket | undefined }>;
const compiledData = new WeakMap<RegexPattern, CompiledData>();
const readCompiledData: typeof compiledData.get = WeakMap.prototype.get.bind(compiledData);
const writeCompiledData: typeof compiledData.set = WeakMap.prototype.set.bind(compiledData);
const freezeCompiledData = Object.freeze;
const setCompiledDataPrototype = Object.setPrototypeOf;

function compileData(units: number, ticket: CompileTicket | undefined): CompiledData {
  // Own fields keep the hot accounting layout uniform and cannot inherit hooks.
  // Captured operations must not reveal or replace the private charge record.
  return freezeCompiledData(setCompiledDataPrototype({ units, ticket }, null));
}

export type RegexCompilationOperation =
  | {kind: "length" | "flags" | "work" | "allocate"; units: number}
  | {kind: "scan" | "scan-flags"; from: number; units: number};
export type CompilationTask = {
  operations: RegexCompilationOperation[];
  scratch?: boolean;
  nesting?: {depth: number; message: string};
  literal?: {raw: string; line: number; column: number};
};

export class CompileScope {
  readonly tickets = new Set<CompileTicket>();
  closed = false;

  constructor(
    readonly owner?: CompileOwner,
    readonly parent?: CompileScope,
    readonly pendingCompilation?: CompilationTask[],
    readonly admittedSource: boolean = parent?.admittedSource ?? false
  ) {}

  forward(tickets: Iterable<CompileTicket>, parent: CompileScope): void {
    if (parent === this) return;
    if (this.owner !== parent.owner) throw new SandboxError("reentry");
    for (const ticket of tickets) {
      if (!this.tickets.delete(ticket)) continue;
      if (ticket.owner.budget.compileTicketUsage(ticket) > 0) parent.tickets.add(ticket);
    }
  }

  dispose(): void {
    for (const ticket of this.tickets) ticket.owner.budget.discardCompileTicket(ticket);
    this.tickets.clear();
    this.closed = true;
  }
}

export type RegexCompileProgress = { allocations: number; depth: number; work: number };

export class RegexCompileGuard {
  private allocations = 0;
  private depth = 0;
  private readonly ticket?: CompileTicket;
  private retained = false;

  constructor(private readonly scope?: CompileScope, private readonly progress?: RegexCompileProgress, private readonly recording?: CompilationTask,
    private readonly admittedSource = scope?.admittedSource ?? false) {
    this.allocations = progress?.allocations ?? 0;
    this.depth = progress?.depth ?? 0;
    if (recording === undefined && scope?.owner !== undefined) {
      this.ticket = scope.owner.budget.createCompileTicket(scope.owner);
      scope.tickets.add(this.ticket);

    }
  }

  checkLength(length: number, flags = false): void {
    if (this.recording !== undefined) { this.recording.operations.push({kind: flags ? "flags" : "length", units: length}); return; }
    const hard = flags ? REGEX_COMPILE_LIMITS.flagsLength
      : this.scope?.owner?.budget.limits.regexSourceLength ?? REGEX_COMPILE_LIMITS.sourceLength;
    const limit = this.admittedSource ? hard : Math.min(hard, this.scope?.owner?.budget.limits.stringLength ?? hard);
    if (length > limit) throw new SandboxError({ budget: "stringLength", current: length, limit });
  }

  work(units: number): void {
    if (this.recording !== undefined) {
      const operations = this.recording.operations;
      const last = operations.at(-1);
      if (units === 1 && (last?.kind === "length" || last?.kind === "flags")) {
        operations.pop();
        const kind = last.kind === "flags" ? "scan-flags" : "scan";
        const previous = operations.at(-1);
        if (previous?.kind === kind && previous.from + previous.units === last.units) previous.units++;
        else operations.push({kind, from: last.units, units: 1});
        return;
      }
      if (last?.kind === "work") last.units += units;
      else this.recording.operations.push({kind: "work", units});
      return;
    }
    if (this.progress !== undefined) { this.progress.work += units; return; }
    const budget = this.scope?.owner?.budget;
    if (budget === undefined) return;
    for (let index = 0; index < units; index += 1) budget.visitNode();
  }

  drain(): void {
    if (this.progress === undefined) return;
    while (this.progress.work > 0) {
      this.scope?.owner?.budget.visitNode();
      this.progress.work--;
    }
  }

  allocate(units: number): void {
    if (this.recording !== undefined) { this.recording.operations.push({kind: "allocate", units}); return; }
    this.checkAllocation(units);
    // Saved grammar frames advance only after admission; do not queue work for
    // an allocation they will need to attempt again after recovery.
    if (this.progress === undefined) this.work(units);
    this.admitAllocation(units);
    if (this.progress !== undefined) this.work(units);
  }

  checkAllocation(units: number): void {
    const next = this.allocations + units;
    const limit = this.scope?.owner?.budget.limits.regexCompileAllocations ?? REGEX_COMPILE_LIMITS.allocations;
    if (next > limit) throw new SandboxError({budget: "dataSize", current: next, limit});
  }

  admitAllocation(units: number): void {
    this.checkAllocation(units);
    const next = this.allocations + units;
    if (this.ticket !== undefined) {
      this.ticket.owner.budget.resizeCompileTicket(this.ticket, next);
    }
    this.allocations = next;
    if (this.progress !== undefined) this.progress.allocations = next;
  }

  array(length: number, units = 1): void {
    this.scope?.owner?.budget.allocateArrayLength(length);
    this.allocate(units);
  }

  enterGroup(): void {
    const next = this.depth + 1;
    if (next > REGEX_COMPILE_LIMITS.depth) {
      throw new SandboxError({
        budget: "dataDepth",
        current: next,
        limit: REGEX_COMPILE_LIMITS.depth
      });
    }
    this.depth = next;
    if (this.progress !== undefined) this.progress.depth = next;
  }

  leaveGroup(): void {
    this.depth -= 1;
    if (this.progress !== undefined) this.progress.depth = this.depth;
  }

  preflight(source: string, flags: string): void {
    this.checkLength(source.length);
    this.checkLength(flags.length, true);
    let escaped = false;
    let characterClass = false;
    let nesting = 0;
    for (let position = 0; position < source.length; position += 1) {
      this.work(1);
      const character = source[position];
      if (escaped) {
        escaped = false;
      } else if (character === "\\") {
        escaped = true;
      } else if (character === "[" && !characterClass) {
        characterClass = true;
      } else if (character === "]" && characterClass) {
        characterClass = false;
      } else if (!characterClass && character === "(") {
        nesting += 1;
        this.enterGroup();
      } else if (!characterClass && character === ")" && nesting > 0) {
        nesting -= 1;
        this.leaveGroup();
      }
    }
    this.depth = 0;
    this.work(flags.length);
  }

  retain(pattern: RegexPattern, valueUnits = 0): void {
    const units = measurePattern(pattern);
    if (this.ticket !== undefined) {
      this.ticket.owner.budget.resizeCompileTicket(this.ticket, units + valueUnits);
    }
    writeCompiledData(pattern, compileData(units, this.ticket));
    this.retained = true;
  }

  retainScratch(): void {
    if (this.recording !== undefined) this.recording.scratch = true;
    this.retained = true;
  }

  close(): void {
    if (this.retained || this.ticket === undefined) return;
    this.ticket.owner.budget.discardCompileTicket(this.ticket);
    this.scope?.tickets.delete(this.ticket);
  }
}

export function regexCompiledData(pattern: RegexPattern): CompiledData {
  return readCompiledData(pattern) ?? compileData(measurePattern(pattern), undefined);
}

function measurePattern(pattern: RegexPattern): number {
  let units = 10 + pattern.source.length + measureNode(pattern.body);
  if (pattern.groups !== undefined) {
    units += 1;
    for (const [name, indices] of Object.entries(pattern.groups)) units += name.length + 2 + indices.length;
  }
  return units;
}

function measureNode(root: RegexNode): number {
  const pending = [root];
  let units = 0;
  while (pending.length > 0) {
    const node = pending.pop()!;
    switch (node.type) {
      case "empty": case "dot": units += 2; break;
      case "literal": units += 3 + node.value.length; break;
      case "namedBackreference": units += 3 + node.name.length; break;
      case "anchor": case "wordBoundary": case "backreference": units += 3; break;
      case "characterClass":
        units += 5 + node.items.length;
        if (node.operation !== undefined) units += 1 + node.operation.length;
        if (node.strings !== undefined) units += 1;
        for (const item of node.items) {
          if (item.type === "set") { units += 3; pending.push({type: "characterClass", ...item.value}); }
          else units += item.type === "character" ? 3 + item.value.length
            : item.type === "range" ? 4 + item.from.length + item.to.length
            : item.type === "property" ? 4 + item.value.length + (item.strings === undefined ? 0 : 1)
            : item.type === "strings" ? 4 + item.values.reduce((total, value) => total + 1 + value.length, 0) : 4;
        }
        break;
      case "sequence": case "alternation": {
        const children = node.type === "sequence" ? node.elements : node.alternatives;
        units += 4 + children.length;
        for (const child of children) pending.push(child);
        break;
      }
      case "group":
        units += 5 + (node.name === undefined ? 0 : 1 + node.name.length) +
          (node.modifiers === undefined ? 0 : 2 + Object.keys(node.modifiers).length);
        pending.push(node.body); break;
      case "lookahead": case "lookbehind": units += 4; pending.push(node.body); break;
      case "quantifier":
        units += Object.hasOwn(node, "max") ? 6 : 5;
        for (const bound of [node.min, node.max]) if (typeof bound === "bigint") units += bound.toString(16).length - 1;
        pending.push(node.body); break;
    }
  }
  return units;
}
