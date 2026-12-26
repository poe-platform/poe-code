import { replaceErrorStack } from "../error/shape.js";
import { releaseTemplateObjects } from "./template-cache.js";
import {getJobAttribution, withJobAttribution} from "./jobs.js";

export type BudgetName =
  | "steps"
  | "deadline"
  | "callDepth"
  | "stringLength"
  | "arrayLength"
  | "dataSize"
  | "dataDepth";

export type BudgetOptions = {
  maxSteps?: number;
  deadline?: number | Date;
  maxCallDepth?: number;
  stringLength?: number;
  regexSourceLength?: number;
  regexCompileAllocations?: number;
  arrayLength?: number;
  dataSize?: number;
};

export const REGEX_COMPILE_LIMITS = Object.freeze({
  sourceLength: Infinity,
  flagsLength: Infinity,
  depth: Infinity,
  allocations: Infinity
});
const DEADLINE_CHECK_INTERVAL = 1_024;

export class SandboxError extends Error {
  readonly code: "aborted" | "budgetExceeded" | "reentry";
  readonly budget?: BudgetName;
  readonly current?: number;
  readonly limit?: number;

  constructor(input: "aborted");
  constructor(input: "reentry");
  constructor(input: { budget: BudgetName; current: number; limit: number });
  constructor(
    input: "aborted" | "reentry" | { budget: BudgetName; current: number; limit: number }
  ) {
    super(
      input === "aborted"
        ? "aborted"
        : input === "reentry"
          ? "Sandbox object is already running."
          : `Sandbox budget exceeded for ${input.budget}: ${input.current} > ${input.limit}.`
    );
    this.name = "SandboxError";
    replaceErrorStack(this);

    if (input === "aborted") {
      this.code = "aborted";
      return;
    }

    if (input === "reentry") {
      this.code = "reentry";
      return;
    }

    this.code = "budgetExceeded";
    this.budget = input.budget;
    this.current = input.current;
    this.limit = input.limit;
  }
}

type BudgetLimits = {
  maxSteps?: number;
  maxCallDepth?: number;
  stringLength?: number;
  regexSourceLength?: number;
  regexCompileAllocations?: number;
  arrayLength?: number;
  dataSize?: number;
};

export function isFatalSandboxError(error: unknown): error is SandboxError {
  return (
    error instanceof SandboxError && (error.code === "budgetExceeded" || error.code === "reentry")
  );
}

export type CompileOwner = {
  readonly budget: Budget;
  readonly generation: number;
};

export type CompileTicket = {
  readonly owner: CompileOwner;
};

type PendingDeadline = {
  readonly deadline: number;
  onExceeded?: (reason: SandboxError) => void;
  previous?: PendingDeadline;
  next?: PendingDeadline;
  active: boolean;
};

class BudgetAccounting {
  readonly deadline?: number;
  readonly limits: Readonly<BudgetLimits>;
  stepsUsed = 0;
  peakCallDepth = 0;
  currentDataSize = 0;
  peakDataSize = 0;

  currentCallDepth = 0;
  allChecksSuspended = 0;
  deadlineChecksSuspended = 0;
  visitsUntilDeadlineCheck = DEADLINE_CHECK_INTERVAL;
  pendingDeadlines?: PendingDeadline;
  earliestPendingDeadline?: PendingDeadline;
  retainedDataSize = 0;
  readonly retainedData = new Map<object, number>();
  readonly retainedValueSources = new Map<object, () => Iterable<unknown> | undefined>();
  compileGeneration = 0;
  activeCompileOwner?: CompileOwner;
  defaultCompileOwner?: CompileOwner;
  compileUses = 0;
  provisionalScopes = 0;
  readonly compileTickets = new Map<CompileTicket, number>();
  readonly completedCompileTickets = new Set<CompileTicket>();
  reconciliationHolds = 0;
  readonly deferredCompileDiscards = new Set<CompileTicket>();

  realmViews?: Set<WeakRef<Budget>>;

  constructor(options: BudgetOptions = {}) {
    this.deadline = normalizeDeadline(options.deadline);
    this.limits = Object.freeze({
      maxSteps: normalizeLimit("maxSteps", options.maxSteps),
      maxCallDepth: normalizeLimit("maxCallDepth", options.maxCallDepth),
      stringLength: normalizeLimit("stringLength", options.stringLength),
      ...(options.regexSourceLength === undefined ? {} : {
        regexSourceLength: normalizeRegexLimit("regexSourceLength", options.regexSourceLength)
      }),
      ...(options.regexCompileAllocations === undefined ? {} : {
        regexCompileAllocations: normalizeRegexLimit("regexCompileAllocations", options.regexCompileAllocations)
      }),
      arrayLength: normalizeLimit("arrayLength", options.arrayLength),
      dataSize: normalizeLimit("dataSize", options.dataSize)
    });
  }
}

export class Budget {
  private ownAccounting: BudgetAccounting;
  private borrowedExecution = false;
  private definingRealm?: Budget;
  private executionViews?: WeakMap<BudgetAccounting, Budget>;
  private realmView = false;
  private realmLease = false;

  constructor(options: BudgetOptions = {}) {
    this.ownAccounting = new BudgetAccounting(options);
  }

  private get accounting(): BudgetAccounting {
    return this.borrowedExecution
      ? getJobAttribution(this) as BudgetAccounting | undefined ?? this.ownAccounting
      : this.ownAccounting;
  }

  get realm(): Budget { return this.definingRealm ?? this; }

  forExecution(caller: Budget): Budget {
    const accounting = caller.accounting;
    if (accounting === this.ownAccounting) return this;
    let view = this.executionViews?.get(accounting);
    if (view === undefined) {
      view = new Budget();
      view.ownAccounting = accounting;
      view.definingRealm = this.realm;
      (this.executionViews ??= new WeakMap()).set(accounting, view);
    }
    return view;
  }

  withExecution<Result>(caller: Budget, task: () => Result): Result {
    // Keep realm-indexed tables on this Budget, while this invocation and its
    // async continuations charge the caller. Concurrent calls keep separate owners.
    const accounting = caller.accounting;
    if (accounting === this.accounting) return task();
    this.borrowedExecution = true;
    return withJobAttribution(this, accounting, task);
  }

  get deadline(): number | undefined { return this.accounting.deadline; }
  get limits(): Readonly<BudgetLimits> { return this.accounting.limits; }
  get stepsUsed(): number { return this.accounting.stepsUsed; }
  set stepsUsed(value: number) { this.accounting.stepsUsed = value; }
  get peakCallDepth(): number { return this.accounting.peakCallDepth; }
  set peakCallDepth(value: number) { this.accounting.peakCallDepth = value; }
  get currentDataSize(): number { return this.accounting.currentDataSize; }
  set currentDataSize(value: number) { this.accounting.currentDataSize = value; }
  get peakDataSize(): number { return this.accounting.peakDataSize; }
  set peakDataSize(value: number) { this.accounting.peakDataSize = value; }
  get currentCallDepth(): number { return this.accounting.currentCallDepth; }
  set currentCallDepth(value: number) { this.accounting.currentCallDepth = value; }

  // Pending host operations keep their elapsed deadline active during sampled
  // synchronous work. Linked private records need no observable native hooks.
  acquireDeadline(deadline: number, onExceeded?: (reason: SandboxError) => void): () => void {
    if (!Number.isFinite(deadline)) throw new TypeError("Deadline must be a finite timestamp.");
    const accounting = this.accounting;
    const pending: PendingDeadline = {
      deadline, onExceeded,
      next: accounting.pendingDeadlines, active: true
    };
    if (pending.next !== undefined) pending.next.previous = pending;
    accounting.pendingDeadlines = pending;
    if (accounting.earliestPendingDeadline === undefined ||
        pending.deadline < accounting.earliestPendingDeadline.deadline)
      accounting.earliestPendingDeadline = pending;
    return () => {
      if (!pending.active) return;
      pending.active = false;
      if (pending.previous === undefined) accounting.pendingDeadlines = pending.next;
      else pending.previous.next = pending.next;
      if (pending.next !== undefined) pending.next.previous = pending.previous;
      pending.previous = pending.next = undefined;
      pending.onExceeded = undefined;
      if (accounting.earliestPendingDeadline !== pending) return;
      accounting.earliestPendingDeadline = undefined;
      for (let next = accounting.pendingDeadlines; next !== undefined; next = next.next)
        if (accounting.earliestPendingDeadline === undefined ||
            next.deadline < accounting.earliestPendingDeadline.deadline)
          accounting.earliestPendingDeadline = next;
    };
  }

  forkRealm(): Budget {
    // Realm-indexed caches use the view identity; all limits and usage stay shared.
    const view = new Budget();
    view.ownAccounting = this.accounting;
    view.realmView = true;
    const views = this.accounting.realmViews ??= new Set([new WeakRef(this)]);
    views.add(new WeakRef(view));
    return view;
  }

  acquireRealmOwner(): ReturnType<Budget["acquireCompileOwner"]> {
    // Only explicit realm views share a live compile owner; each view still
    // owns distinct realm-indexed caches and at most one live realm.
    if (this.realmLease) throw new SandboxError("reentry");
    const lease = this.acquireCompileOwner(
      !this.realmView,
      this.realmView ? this.accounting.activeCompileOwner : undefined,
    );
    this.realmLease = true;
    let released = false;
    return {
      owner: lease.owner,
      release: () => {
        if (released) return;
        released = true;
        this.realmLease = false;
        lease.release();
      },
    };
  }

  visitNode(units = 1): void {
    if (!Number.isSafeInteger(units) || units < 0) {
      throw new Error("units must be a non-negative safe integer.");
    }
    if (units === 0) return;

    this.accounting.stepsUsed += units;
    this.checkSampledDeadline(units);

    if (
      this.accounting.allChecksSuspended === 0 &&
      this.accounting.limits.maxSteps !== undefined &&
      this.accounting.stepsUsed > this.accounting.limits.maxSteps
    ) {
      throw new SandboxError({
        budget: "steps",
        current: this.accounting.stepsUsed,
        limit: this.accounting.limits.maxSteps
      });
    }
  }

  allocateString(value: string): string {
    this.allocateStringLength(value.length);
    return value;
  }

  allocateStringLength(length: number): void {
    if (
      this.accounting.allChecksSuspended === 0 &&
      this.accounting.limits.stringLength !== undefined &&
      length > this.accounting.limits.stringLength
    ) {
      throw new SandboxError({
        budget: "stringLength",
        current: length,
        limit: this.accounting.limits.stringLength
      });
    }
  }

  reserveString(length: number): () => void {
    if (!Number.isSafeInteger(length) || length < 0) {
      throw new RangeError("string length must be a nonnegative safe integer");
    }
    if (this.accounting.allChecksSuspended === 0 && this.accounting.limits.stringLength !== undefined
      && length > this.accounting.limits.stringLength) {
      throw new SandboxError({ budget: "stringLength", current: length, limit: this.accounting.limits.stringLength });
    }
    return this.provisionDataUsage(length);
  }

  allocateArrayLength(length: number): void {
    if (
      this.accounting.allChecksSuspended === 0 &&
      this.accounting.limits.arrayLength !== undefined &&
      length > this.accounting.limits.arrayLength
    ) {
      throw new SandboxError({
        budget: "arrayLength",
        current: length,
        limit: this.accounting.limits.arrayLength
      });
    }
  }

  allocateCollectionEntries(count: number): void {
    this.allocateArrayLength(count);
  }

  reconcileDataUsage(usage: number): void {
    const measured = usage + this.accounting.retainedDataSize;
    const total = this.reconciliationDeferred ? Math.max(measured, this.accounting.currentDataSize) : measured;
    this.checkDataUsage(total);
    this.accounting.currentDataSize = total;
    this.accounting.peakDataSize = Math.max(this.accounting.peakDataSize, total);
  }

  setRetainedDataUsage(owner: object, usage: number): void {
    if (!Number.isSafeInteger(usage) || usage < 0) {
      throw new TypeError("Retained data usage must be a non-negative safe integer.");
    }
    const delta = usage - (this.accounting.retainedData.get(owner) ?? 0);
    const total = this.accounting.currentDataSize + delta;
    this.checkDataUsage(total);
    if (usage === 0) this.accounting.retainedData.delete(owner);
    else this.accounting.retainedData.set(owner, usage);
    this.accounting.retainedDataSize += delta;
    this.accounting.currentDataSize = total;
    this.accounting.peakDataSize = Math.max(this.accounting.peakDataSize, total);
  }

  setRetainedValues(owner: object, values: (() => Iterable<unknown> | undefined) | undefined): void {
    if (values === undefined) this.accounting.retainedValueSources.delete(owner);
    else this.accounting.retainedValueSources.set(owner, values);
  }

  get reconciliationDeferred(): boolean {
    return this.accounting.reconciliationHolds > 0;
  }

  deferReconciliation(): () => void {
    this.accounting.reconciliationHolds++;
    const generation = this.accounting.compileGeneration;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (generation !== this.accounting.compileGeneration) return;
      if (--this.accounting.reconciliationHolds !== 0) return;
      for (const ticket of this.accounting.deferredCompileDiscards)
        this.accounting.completedCompileTickets.add(ticket);
      this.accounting.deferredCompileDiscards.clear();
    };
  }

  *retainedValues(): Iterable<unknown> {
    for (const values of this.accounting.retainedValueSources.values()) {
      const retained = values();
      if (retained !== undefined) yield* retained;
    }
  }

  acquireCompileOwner(
    reset = false,
    owner?: CompileOwner
  ): {
    owner: CompileOwner;
    release: () => void;
  } {
    if (
      (owner !== undefined &&
        (owner.budget.accounting !== this.accounting || owner.generation !== this.accounting.compileGeneration)) ||
      (this.accounting.activeCompileOwner !== undefined && this.accounting.activeCompileOwner !== owner) ||
      (reset && (this.accounting.compileUses !== 0 || owner !== undefined))
    ) {
      throw new SandboxError("reentry");
    }
    if (reset) this.reset();
    const selected = owner ?? (this.accounting.defaultCompileOwner ??= Object.freeze({ budget: this, generation: this.accounting.compileGeneration }));
    this.accounting.activeCompileOwner = selected;
    this.accounting.compileUses += 1;
    let released = false;
    return {
      owner: selected,
      release: () => {
        if (released) return;
        released = true;
        this.accounting.compileUses -= 1;
        if (this.accounting.compileUses === 0) this.accounting.activeCompileOwner = undefined;
      }
    };
  }

  createCompileTicket(owner: CompileOwner): CompileTicket {
    if (
      owner.budget.accounting !== this.accounting ||
      owner.generation !== this.accounting.compileGeneration ||
      this.accounting.activeCompileOwner !== owner
    ) {
      throw new SandboxError("reentry");
    }
    const ticket = Object.freeze({ owner });
    this.accounting.compileTickets.set(ticket, 0);
    return ticket;
  }

  compileTicketUsage(ticket: CompileTicket): number {
    return ticket.owner.generation === this.accounting.compileGeneration
      ? (this.accounting.compileTickets.get(ticket) ?? 0)
      : 0;
  }

  resizeCompileTicket(ticket: CompileTicket, usage: number): void {
    if (ticket.owner.generation !== this.accounting.compileGeneration || !this.accounting.compileTickets.has(ticket)) {
      throw new SandboxError("reentry");
    }
    if (this.reconciliationDeferred) usage = Math.max(usage, this.compileTicketUsage(ticket));
    this.setRetainedDataUsage(ticket, usage);
    this.accounting.compileTickets.set(ticket, usage);
  }

  discardCompileTicket(ticket: CompileTicket): void {
    if (ticket.owner.generation !== this.accounting.compileGeneration) return;
    const usage = this.accounting.compileTickets.get(ticket);
    if (usage === undefined) return;
    if (this.reconciliationDeferred) {
      this.accounting.deferredCompileDiscards.add(ticket);
      return;
    }
    this.accounting.compileTickets.delete(ticket);
    this.accounting.completedCompileTickets.delete(ticket);
    this.accounting.retainedData.delete(ticket);
    this.accounting.retainedDataSize -= usage;
    this.accounting.currentDataSize -= usage;
  }

  reconcileCompileData(
    usage: number,
    included: ReadonlySet<CompileTicket>,
    transferred: ReadonlySet<CompileTicket> = included,
    retainedOwner?: object,
    complete = false
  ): ReadonlySet<CompileTicket> {
    if (this.reconciliationDeferred) {
      if (retainedOwner !== undefined) this.setRetainedDataUsage(retainedOwner, usage);
      else {
        // Keep tickets owned while another job can still use them. Their bytes
        // already appear in the measured graph, so do not charge them twice.
        let includedUsage = 0;
        for (const ticket of included) includedUsage += this.compileTicketUsage(ticket);
        const measured = usage + this.accounting.retainedDataSize - includedUsage;
        const total = Math.max(measured, this.accounting.currentDataSize);
        this.checkDataUsage(total);
        this.accounting.currentDataSize = total;
        this.accounting.peakDataSize = Math.max(this.accounting.peakDataSize, total);
      }
      return new Set();
    }
    let includedUsage = 0;
    let transferredUsage = 0;
    let discardedUsage = 0;
    const releasing: CompileTicket[] = [];
    const retained = new Set<CompileTicket>();
    for (const ticket of included) {
      const charge = this.compileTicketUsage(ticket);
      includedUsage += charge;
      if (
        charge > 0 &&
        transferred.has(ticket) &&
        (this.accounting.provisionalScopes === 0 || retainedOwner !== undefined)
      ) {
        releasing.push(ticket);
        transferredUsage += charge;
      } else if (charge > 0 && complete && transferred.has(ticket)) {
        retained.add(ticket);
      }
    }
    if (retainedOwner === undefined) {
      for (const ticket of this.accounting.completedCompileTickets) {
        if (included.has(ticket)) continue;
        releasing.push(ticket);
        discardedUsage += this.compileTicketUsage(ticket);
      }
    }
    const oldOwnerUsage =
      retainedOwner === undefined ? 0 : (this.accounting.retainedData.get(retainedOwner) ?? 0);
    const nextRetained =
      this.accounting.retainedDataSize -
      transferredUsage -
      discardedUsage +
      (retainedOwner === undefined ? 0 : usage - oldOwnerUsage);
    const measured =
      retainedOwner === undefined
        ? usage - includedUsage + transferredUsage
        : this.accounting.currentDataSize - this.accounting.retainedDataSize;
    const total = measured + nextRetained;
    this.checkDataUsage(total);
    for (const ticket of releasing) {
      this.accounting.compileTickets.delete(ticket);
      this.accounting.completedCompileTickets.delete(ticket);
      this.accounting.retainedData.delete(ticket);
    }
    if (retainedOwner !== undefined) {
      if (usage === 0) this.accounting.retainedData.delete(retainedOwner);
      else this.accounting.retainedData.set(retainedOwner, usage);
    }
    this.accounting.retainedDataSize = nextRetained;
    this.accounting.currentDataSize = total;
    this.accounting.peakDataSize = Math.max(this.accounting.peakDataSize, total);
    for (const ticket of retained) this.accounting.completedCompileTickets.add(ticket);
    return retained;
  }

  chargeDataUsage(usage: number): void {
    const total = this.accounting.currentDataSize + usage;
    this.checkDataUsage(total);
    this.accounting.currentDataSize = total;
    this.accounting.peakDataSize = Math.max(this.accounting.peakDataSize, total);
  }

  provisionDataUsage(usage: number): (commit?: boolean) => void {
    const previous = this.accounting.currentDataSize;
    const previousRetained = this.accounting.retainedDataSize;
    const next = previous + usage;
    this.checkDataUsage(next);
    this.accounting.currentDataSize = next;
    this.accounting.peakDataSize = Math.max(this.accounting.peakDataSize, next);
    const generation = this.accounting.compileGeneration;
    this.accounting.provisionalScopes += 1;

    let released = false;
    return (commit = false) => {
      if (released) return;
      released = true;
      if (generation !== this.accounting.compileGeneration) return;
      this.accounting.provisionalScopes -= 1;
      if (!commit) {
        const restored = previous + this.accounting.retainedDataSize - previousRetained;
        this.accounting.currentDataSize = this.reconciliationDeferred
          ? Math.max(restored, this.accounting.currentDataSize) : restored;
      }
    };
  }

  enterCall(): () => void {
    return this.enterDepth();
  }

  enterAwait(): () => void {
    return this.enterDepth();
  }

  reset(): void {
    if (this.accounting.compileUses !== 0) throw new SandboxError("reentry");
    releaseTemplateObjects(this);
    for (const reference of this.accounting.realmViews ?? []) {
      const view = reference.deref();
      if (view === undefined) this.accounting.realmViews!.delete(reference);
      else if (view !== this) releaseTemplateObjects(view);
    }
    this.accounting.compileGeneration += 1;
    this.accounting.defaultCompileOwner = undefined;
    this.accounting.provisionalScopes = 0;
    this.accounting.compileTickets.clear();
    this.accounting.completedCompileTickets.clear();
    this.accounting.reconciliationHolds = 0;
    this.accounting.deferredCompileDiscards.clear();
    this.accounting.stepsUsed = 0;
    this.accounting.peakCallDepth = 0;
    this.accounting.currentCallDepth = 0;
    this.accounting.currentDataSize = 0;
    this.accounting.peakDataSize = 0;
    this.accounting.retainedDataSize = 0;
    this.accounting.retainedData.clear();
    this.accounting.retainedValueSources.clear();
    this.accounting.allChecksSuspended = 0;
    this.accounting.deadlineChecksSuspended = 0;
    this.accounting.visitsUntilDeadlineCheck = DEADLINE_CHECK_INTERVAL;
  }

  suspendChecks(): () => void {
    this.accounting.allChecksSuspended += 1;

    let resumed = false;
    return () => {
      if (resumed) {
        return;
      }

      resumed = true;
      this.accounting.allChecksSuspended -= 1;
    };
  }

  suspendDeadlineChecks(): () => void {
    this.accounting.deadlineChecksSuspended += 1;

    let resumed = false;
    return () => {
      if (resumed) {
        return;
      }

      resumed = true;
      this.accounting.deadlineChecksSuspended -= 1;
    };
  }

  private checkDeadline(): void {
    const pending = this.accounting.earliestPendingDeadline;
    const deadline = this.accounting.deadline === undefined ? pending?.deadline
      : Math.min(this.accounting.deadline, pending?.deadline ?? Infinity);
    if (
      this.accounting.allChecksSuspended > 0 ||
      this.accounting.deadlineChecksSuspended > 0 ||
      deadline === undefined
    ) {
      return;
    }

    const now = Date.now();
    if (now <= deadline) {
      return;
    }

    const reason = new SandboxError({
      budget: "deadline",
      current: now,
      limit: deadline
    });
    if (pending?.deadline === deadline) {
      const notify = pending.onExceeded;
      pending.onExceeded = undefined;
      notify?.(reason);
    }
    throw reason;
  }

  private checkDataUsage(usage: number): void {
    if (
      this.accounting.allChecksSuspended === 0 &&
      this.accounting.limits.dataSize !== undefined &&
      usage > this.accounting.limits.dataSize
    ) {
      throw new SandboxError({
        budget: "dataSize",
        current: usage,
        limit: this.accounting.limits.dataSize
      });
    }
  }

  private checkSampledDeadline(units: number): void {
    if (
      this.accounting.allChecksSuspended > 0 ||
      this.accounting.deadlineChecksSuspended > 0 ||
      (this.accounting.deadline === undefined && this.accounting.earliestPendingDeadline === undefined)
    ) {
      return;
    }

    this.accounting.visitsUntilDeadlineCheck -= units;
    if (this.accounting.visitsUntilDeadlineCheck > 0) {
      return;
    }

    this.accounting.visitsUntilDeadlineCheck =
      DEADLINE_CHECK_INTERVAL - (-this.accounting.visitsUntilDeadlineCheck % DEADLINE_CHECK_INTERVAL);
    this.checkDeadline();
  }

  private enterDepth(): () => void {
    const nextDepth = this.accounting.currentCallDepth + 1;

    if (
      this.accounting.allChecksSuspended === 0 &&
      this.accounting.limits.maxCallDepth !== undefined &&
      nextDepth > this.accounting.limits.maxCallDepth
    ) {
      throw new SandboxError({
        budget: "callDepth",
        current: nextDepth,
        limit: this.accounting.limits.maxCallDepth
      });
    }

    this.accounting.currentCallDepth = nextDepth;
    if (nextDepth > this.accounting.peakCallDepth) {
      this.accounting.peakCallDepth = nextDepth;
    }

    let left = false;
    return () => {
      if (left) {
        return;
      }

      left = true;
      this.accounting.currentCallDepth -= 1;
    };
  }
}

function normalizeDeadline(deadline: BudgetOptions["deadline"]): number | undefined {
  if (deadline === undefined || deadline === Infinity) {
    return undefined;
  }

  return deadline instanceof Date ? deadline.getTime() : deadline;
}

function normalizeLimit(name: keyof BudgetLimits, value: number | undefined): number | undefined {
  if (value === undefined || value === Infinity) {
    return undefined;
  }

  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`${name} must be a non-negative integer.`);
  }

  return value;
}

function normalizeRegexLimit(name: string, value: number | undefined): number | undefined {
  if (value === undefined || value === Infinity) return undefined;
  if (!Number.isSafeInteger(value) || value < 1)
    throw new RangeError(`${name} must be a positive safe integer.`);
  return value;
}
