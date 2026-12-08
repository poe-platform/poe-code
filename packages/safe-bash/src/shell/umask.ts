import type { CommandContext } from "../contracts/command.js";
import { writeText } from "../contracts/io.js";
import { writeDiagnostic } from "../escaping.js";
function parseMask(value: string, previous: number): number | undefined {
  if (value.length && value[0]! >= "0" && value[0]! <= "9") {
    let mode = 0;
    for (const digit of value) {
      if (digit < "0" || digit > "7") return undefined;
      mode = mode * 8 + Number(digit);
      if (mode > 0o777) return undefined;
    }
    return mode;
  }
  let allowed = ~previous & 0o777;
  for (const clause of value.split(",")) {
    let index = 0;
    let who = 0;
    while (index < clause.length && "ugoa".includes(clause[index]!)) {
      who |= { u: 0o700, g: 0o070, o: 0o007, a: 0o777 }[clause[index] as "u" | "g" | "o" | "a"];
      index++;
    }
    who ||= 0o777;
    let operations = 0;
    while (index < clause.length) {
      const operator = clause[index++]!;
      if (!"+-=".includes(operator)) return undefined;
      operations++;
      let bits = 0;
      while (index < clause.length && !"+-=".includes(clause[index]!)) {
        const permission = clause[index++]!;
        // Special bits are valid but do not affect the permission-bit mask.
        if (permission === "s" || permission === "t") continue;
        if (permission === "r") bits |= 0o444;
        else if (permission === "w") bits |= 0o222;
        else if (permission === "x") bits |= 0o111;
        else if (permission === "X") bits |= (~previous & 0o111) ? 0o111 : 0;
        else if ("ugo".includes(permission)) {
          const shift = permission === "u" ? 6 : permission === "g" ? 3 : 0;
          // Bash copies from the permissions at the start of this invocation.
          const triad = (~previous >> shift) & 7;
          bits = triad | triad << 3 | triad << 6;
        } else return undefined;
      }
      bits &= who;
      allowed = operator === "=" ? (allowed & ~who) | bits : operator === "+" ? allowed | bits : allowed & ~bits;
    }
    if (!operations) return undefined;
  }
  return ~allowed & 0o777;
}

function symbolicMask(mask: number): string {
  return ["u", "g", "o"].map((who, index) => {
    const bits = (~mask >> (6 - index * 3)) & 7;
    return `${who}=${bits & 4 ? "r" : ""}${bits & 2 ? "w" : ""}${bits & 1 ? "x" : ""}`;
  }).join(",");
}

export async function umaskBuiltin(context: CommandContext, state: { umask?: number }): Promise<number> {
  let symbolic = false;
  let printable = false;
  let index = 0;
  while (index < context.args.length && context.args[index]!.startsWith("-") && context.args[index] !== "-") {
    const option = context.args[index++]!;
    if (option === "--") break;
    for (const flag of option.slice(1)) {
      if (flag === "S") symbolic = true;
      else if (flag === "p") printable = true;
      else { await writeDiagnostic(context.stderr, `umask: ${option}: invalid option\n`); return 2; }
    }
  }
  const operand = context.args[index];
  if (operand !== undefined) {
    const mask = parseMask(operand, state.umask ?? 0o022);
    if (mask === undefined) {
      const reason = operand.length && operand[0]! >= "0" && operand[0]! <= "9" ? "octal number out of range" : "invalid mode";
      await writeDiagnostic(context.stderr, `umask: ${operand}: ${reason}\n`);
      return 1;
    }
    state.umask = mask;
    if (!symbolic) return 0;
    printable = false;
  }
  const mask = state.umask ?? 0o022;
  const value = symbolic ? symbolicMask(mask) : mask.toString(8).padStart(4, "0");
  await writeText(context.stdout, `${printable ? symbolic ? "umask -S " : "umask " : ""}${value}\n`);
  return 0;
}
