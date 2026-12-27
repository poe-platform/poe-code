import type { CommandContext } from 'safe-bash-contracts';
import type { Value } from './value.js';

export const filePredicateOperators = ['-a', '-e', '-b', '-c', '-d', '-f', '-g', '-h', '-L', '-k', '-p', '-r', '-s', '-u', '-w', '-x', '-G', '-O', '-N', '-S', '-ef', '-nt', '-ot'] as const;
export interface PredicateCheckRequest { id: string; operator: string; operands: readonly (string | Uint8Array)[]; cwd: string }
export type PredicateCheckRecovery = (
  context: { fs: CommandContext['fs']; signal: AbortSignal }, request: Readonly<PredicateCheckRequest>,
) => 0 | 1 | Promise<0 | 1>;
export interface PredicateCheckBinding { fs: CommandContext['fs']; check: PredicateCheck }
export type PredicateCheckCheckpoint = { operator: string; operands: Value[]; cwd: string; cancelled: boolean } & (
  { phase: 'prepared' | 'started' } | { phase: 'done'; result: 0 | 1 | null }
);

/** A filesystem predicate owns its observation and reference cleanup until accepted. */
export class PredicateCheck {
  readonly operator: string;
  readonly operands: Value[];
  readonly cwd: string;
  readonly controller = new AbortController();
  readonly finished: Promise<void>;
  result: 0 | 1 | undefined;
  failure: { reason: unknown; fatal: boolean } | undefined;

  constructor(readonly id: string, request: PredicateCheckCheckpoint, execute: (signal: AbortSignal, cleanupFailures: unknown[]) => number | Promise<number>, wake: () => void) {
    this.operator = request.operator; this.operands = structuredClone(request.operands); this.cwd = request.cwd;
    if (request.cancelled) this.controller.abort(new Error('Predicate check cancelled'));
    const cleanupFailures: unknown[] = [];
    this.finished = (async () => {
      try {
        const result = await execute(this.controller.signal, cleanupFailures);
        if (result !== 0 && result !== 1) this.failure = { reason: new TypeError('Invalid predicate check result'), fatal: true };
        else this.result = result;
      } catch (reason) { this.failure = { reason, fatal: cleanupFailures.length > 0 }; }
      finally { wake(); }
    })();
  }

  matches(id: string, request: PredicateCheckCheckpoint): boolean {
    return this.id === id && this.operator === request.operator && this.cwd === request.cwd && JSON.stringify(this.operands) === JSON.stringify(request.operands);
  }
}
