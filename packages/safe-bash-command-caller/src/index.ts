import { writeText, type ByteSink, type CommandDefinition, type VirtualShellPlugin } from "safe-bash-contracts";

const help = "caller: caller [expr]\n" +
  "    Return the context of the current subroutine call.\n" +
  "    \n" +
  "    Without EXPR, returns \"$line $filename\".  With EXPR, returns\n" +
  "    \"$line $subroutine $filename\"; this extra information can be used to\n" +
  "    provide a stack trace.\n" +
  "    \n" +
  "    The value of EXPR indicates how many call frames to go back before the\n" +
  "    current one; the top frame is frame 0.\n" +
  "    \n" +
  "    Exit Status:\n" +
  "    Returns 0 unless the shell is not executing a shell function or EXPR\n" +
  "    is invalid.\n";

export interface CallerFrame {
  readonly line: number;
  readonly name?: string | undefined;
  readonly file: string;
}
export interface CallerLimits { readonly maxArgumentBytes: number; readonly maxOutputBytes: number }
export interface CallerCommandsOptions {
  readonly frames?: readonly CallerFrame[];
  readonly limits?: Partial<CallerLimits>;
  readonly replace?: boolean;
}

export function createCallerCommand(options: CallerCommandsOptions = {}): CommandDefinition {
  const limits = { maxArgumentBytes: 1024 * 1024, maxOutputBytes: 1024 * 1024, ...options.limits };
  for (const value of Object.values(limits)) {
    if (value !== Infinity && (!Number.isSafeInteger(value) || value < 0)) throw new RangeError("Invalid caller limit");
  }
  return { name: "caller", async execute(context) {
    const checkBudget = () => {
      context.signal.throwIfAborted();
      context.checkBudget?.();
    };
    checkBudget();
    const byteLength = (text: string): number => {
      let length = 0;
      for (let offset = 0; offset < text.length; offset++) {
        if (offset % 1024 === 0) checkBudget();
        const code = text.charCodeAt(offset);
        if (code < 128) length++;
        else if (code < 2048) length += 2;
        // Count a pair as three bytes for the high surrogate and one for the low.
        // Visiting each code unit keeps cancellation checkpoints exactly 1024 units apart.
        else if (code >= 0xdc00 && code <= 0xdfff && text.charCodeAt(offset - 1) >= 0xd800 && text.charCodeAt(offset - 1) <= 0xdbff) length++;
        else length += 3;
      }
      return length;
    };
    const write = async (sink: ByteSink, parts: readonly string[]) => {
      context.signal.throwIfAborted();
      let outputBytes = 0;
      let units = 0;
      for (const part of parts) {
        outputBytes += byteLength(part);
        units += part.length;
      }
      if (outputBytes > limits.maxOutputBytes) throw new RangeError("caller output limit exceeded");
      // Single-part help is borrowed; joined output owns UTF-16 text as well as UTF-8 bytes.
      const release = context.memoryBudget?.reserve(outputBytes + (parts.length === 1 ? 0 : units * 2));
      try {
        context.signal.throwIfAborted();
        // Keep admission until the sink retires its bytes, even if cancellation arrives first.
        await writeText(sink, parts.length === 1 ? parts[0]! : parts.join(""));
        context.signal.throwIfAborted();
      } finally { release?.(); }
    };
    let bytes = 0;
    for (const arg of context.args) {
      checkBudget();
      bytes += byteLength(arg);
      if (bytes > limits.maxArgumentBytes) throw new RangeError("caller argument limit exceeded");
    }
    if (context.args[0] === "--help") {
      await write(context.stdout, [help]);
      return { exitCode: 2 };
    }
    if (!options.frames?.length) return { exitCode: 1 };
    const terminated = context.args[0] === "--";
    const operand = context.args[terminated ? 1 : 0];
    const invalid = async (value: string, reason = value.startsWith("0x") ? "invalid hex number"
      : value[0] === "0" && value.length > 1 && value.charCodeAt(1) >= 48 && value.charCodeAt(1) <= 57 ? "invalid octal number" : "invalid number") => {
      await write(context.stderr, ["caller: ", value, ": ", reason, "\ncaller: usage: caller [expr]\n"]);
      return { exitCode: 2 };
    };
    let index = 0;
    if (operand !== undefined) {
      if (!terminated && operand.startsWith("-") && operand !== "-") {
        const release = context.memoryBudget?.reserve(2 * 2);
        try { return await invalid(operand.slice(0, 2), "invalid option"); }
        finally { release?.(); }
      }
      let offset = 0;
      // strtoimax skips C-locale whitespace; legal_number only allows trailing blanks.
      while (offset < operand.length && " \t\n\r\v\f".includes(operand[offset]!)) {
        if (offset % 1024 === 0) checkBudget();
        offset++;
      }
      let end = operand.length;
      while (end > offset && (operand[end - 1] === " " || operand[end - 1] === "\t")) {
        if (end % 1024 === 0) checkBudget();
        end--;
      }
      const negative = operand[offset] === "-";
      if (negative || operand[offset] === "+") offset++;
      let value = 0n;
      const maximum = negative ? 9223372036854775808n : 9223372036854775807n;
      if (offset >= end) return invalid(operand);
      for (; offset < end; offset++) {
        if (offset % 1024 === 0) checkBudget();
        const digit = operand.charCodeAt(offset) - 48;
        if (digit < 0 || digit > 9) return invalid(operand);
        value = value * 10n + BigInt(digit);
        if (value > maximum) return invalid(operand);
      }
      if (negative && value !== 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) return { exitCode: 1 };
      index = Number(value);
    }
    const frame = options.frames?.[index];
    if (!frame || operand !== undefined && frame.name === undefined) return { exitCode: 1 };
    // Number's shortest decimal representation uses at most 25 UTF-16 code units.
    const release = context.memoryBudget?.reserve(25 * 2);
    try {
      const line = String(frame.line);
      await write(context.stdout, operand === undefined
        ? [line, " ", frame.file, "\n"] : [line, " ", frame.name!, " ", frame.file, "\n"]);
      return { exitCode: 0 };
    } finally { release?.(); }
  } };
}
export function createCallerCommands(options: CallerCommandsOptions = {}): CommandDefinition[] {
  return [createCallerCommand(options)];
}
export function callerCommands(options: CallerCommandsOptions = {}): VirtualShellPlugin {
  return { name: "caller", setup(host) {
    for (const command of createCallerCommands(options)) host.commands.register(command, { replace: options.replace ?? false });
  } };
}
