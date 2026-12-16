import type { ProcessSignals } from 'safe-bash-contracts/process';
export class EnvSignalError extends Error {}

// Stable Linux/GNU signal namespace, independent of the JavaScript host OS.
const names = ['HUP', 'INT', 'QUIT', 'ILL', 'TRAP', 'ABRT', 'BUS', 'FPE', 'KILL', 'USR1', 'SEGV', 'USR2', 'PIPE', 'ALRM', 'TERM', 'STKFLT', 'CHLD', 'CONT', 'STOP', 'TSTP', 'TTIN', 'TTOU', 'URG', 'XCPU', 'XFSZ', 'VTALRM', 'PROF', 'WINCH', 'IO', 'PWR', 'SYS'];
const signals = new Map(names.map((name, index) => [index + 1, name]));
for (let number = 34; number <= 64; number++) signals.set(number,
  number === 34 ? 'RTMIN' : number === 64 ? 'RTMAX' : number <= 49 ? `RTMIN+${number - 34}` : `RTMAX-${64 - number}`);

export interface EnvSignalOptions {
  readonly actions: Map<number, { readonly ignored: boolean; readonly explicit: boolean }>;
  readonly blocks: Map<number, boolean>;
}

function signalNumber(token: string): number {
  let name = token.toUpperCase();
  if (name.startsWith('SIG')) name = name.slice(3);
  const aliases: Readonly<Record<string, string>> = { IOT: 'ABRT', CLD: 'CHLD', POLL: 'IO' };
  name = aliases[name] ?? name;
  let number = names.indexOf(name) + 1;
  const decimal = (value: string) => value.length > 0 && [...value].every(character => character >= '0' && character <= '9');
  if (decimal(name)) number = Number(name);
  else if (name === 'RTMIN') number = 34;
  else if (name === 'RTMAX') number = 64;
  else if (name.startsWith('RTMIN+') && decimal(name.slice(6))) number = 34 + Number(name.slice(6));
  else if (name.startsWith('RTMAX-') && decimal(name.slice(6))) {
    number = 64 - Number(name.slice(6));
    if (number < 34) number = 0;
  }
  if (!signals.has(number)) throw new EnvSignalError(`'${token}': invalid signal`);
  return number;
}

export function setEnvSignalOption(options: EnvSignalOptions, key: string, content?: string): void {
  const selected = content === undefined ? signals.keys() : content.split(',').filter(Boolean).map(signalNumber);
  for (const number of selected) {
    if (key !== 'block-signal') options.actions.set(number, { ignored: key === 'ignore-signal', explicit: content !== undefined });
    if (key !== 'ignore-signal') options.blocks.set(number, key === 'block-signal');
  }
}

/** Invocation-local signal dispositions. Nested env executions replace rules
 * against the original channel, so --default-signal can undo inherited rules.
 * Blocked signals cannot be delivered during this invocation; like the source
 * channel, they are never replayed to a later invocation after cleanup. */
export class EnvProcessSignals implements ProcessSignals {
  private readonly source: ProcessSignals | undefined;
  private readonly ignored: Set<number>;
  private readonly blocked: Set<number>;
  readonly debug: string;

  constructor(options: EnvSignalOptions | undefined, parent?: ProcessSignals) {
    this.source = parent instanceof EnvProcessSignals ? parent.source : parent;
    this.ignored = new Set(parent instanceof EnvProcessSignals ? parent.ignored : []);
    this.blocked = new Set(parent instanceof EnvProcessSignals ? parent.blocked : []);
    const debug: string[] = [];
    for (const [number, name] of signals) {
      const action = options?.actions.get(number);
      if (action === undefined) continue;
      const unchangeable = number === 9 || number === 19;
      if (unchangeable && action.explicit) throw new EnvSignalError(`failed to set signal action for signal ${number}: Invalid argument`);
      if (!unchangeable) {
        if (action.ignored) this.ignored.add(number);
        else this.ignored.delete(number);
      }
      debug.push(`Reset signal ${name} (${number}) to ${action.ignored ? 'IGNORE' : 'DEFAULT'}${unchangeable ? ' (failure ignored)' : ''}\n`);
    }
    for (const [number, name] of signals) {
      const block = options?.blocks.get(number);
      if (block === undefined) continue;
      if (block && number !== 9 && number !== 19) this.blocked.add(number);
      else this.blocked.delete(number);
      debug.push(`signal ${name} (${number}) mask set to ${block ? 'BLOCK' : 'UNBLOCK'}\n`);
    }
    this.debug = debug.join('');
  }

  report(): string {
    let report = '';
    for (const [number, name] of signals) {
      const states = [this.blocked.has(number) ? 'BLOCK' : '', this.ignored.has(number) ? 'IGNORE' : ''].filter(Boolean);
      if (states.length) report += `${name.padEnd(10)} (${String(number).padStart(2)}): ${states.join(',')}\n`;
    }
    return report;
  }

  subscribe(accept: Parameters<ProcessSignals['subscribe']>[0]): ReturnType<ProcessSignals['subscribe']> {
    return this.source?.subscribe(async event => {
      if (this.ignored.has(event.number) || this.blocked.has(event.number)) return { sequence: event.sequence };
      return accept(event);
    }) ?? (() => {});
  }
}
