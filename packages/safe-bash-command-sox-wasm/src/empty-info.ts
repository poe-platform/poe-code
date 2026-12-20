import type { CommandContext, CommandResult } from 'safe-bash-contracts';
import { writeBytes } from 'safe-bash-contracts/io';

/** Finish valid operand-free inspections without loading the audio runtime. */
export async function emptyAudioInfo(context: CommandContext, args: readonly string[], maxOutputBytes: number): Promise<CommandResult | undefined> {
  if (args.length === 0) return;
  let flag = '', totals = false;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === '--') {
      if (index !== args.length - 1) return;
      break;
    }
    if (!arg.startsWith('-') || arg === '-') return;
    for (let offset = 1; offset < arg.length; offset++) {
      const option = arg[offset]!;
      if (option === 'T') totals = true;
      else if (option === 'V') {
        const value = arg.slice(offset + 1);
        if (value) {
          const digits = value.startsWith('+') ? value.slice(1) : value;
          if (!digits || [...digits].some(digit => digit < '0' || digit > '9') || !Number.isSafeInteger(Number(value))) return;
        }
        break;
      } else if ('trcsdDbBpea'.includes(option)) flag = option;
      else return;
    }
  }
  context.checkBudget?.();
  const warning = totals && flag && !'sdD'.includes(flag);
  const text = warning ? 'soxi: ignoring -T; n/a with other given option'
    : totals && flag ? flag === 'd' ? '00:00:00.00\n' : '0.000000\n' : '';
  const bytes = new TextEncoder().encode(text);
  if (bytes.byteLength > maxOutputBytes) {
    await writeBytes(context.stderr, new TextEncoder().encode(`${context.command}: Media output limit exceeded\n`), context.signal);
    return { exitCode: 1 };
  }
  if (bytes.length) await writeBytes(warning ? context.stderr : context.stdout, bytes, context.signal);
  context.signal.throwIfAborted();
  context.checkBudget?.();
  return { exitCode: 0 };
}
