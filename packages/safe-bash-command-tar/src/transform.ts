import type { CommandContext } from "safe-bash-contracts";
import { checkPath,fail,type ArchiveLimits } from "safe-bash-io-engine/commands/archive/internal";
import { Budget } from "safe-bash-io-engine/commands/text-programs/shared";
import { Pattern,substitute } from "safe-bash-regex-engine/text/regex";

export interface NameTransform {
  readonly pattern: Pattern;
  readonly replacement: string;
  readonly global: boolean;
  readonly occurrence: number;
  readonly scope: ReadonlySet<"r" | "s" | "h">;
}

export function parseTransform(source: string): NameTransform[] {
  const transforms: NameTransform[] = [];
  let offset = 0;
  while (offset < source.length) {
    if (source[offset++] !== "s") fail("only substitution transforms are supported");
    const delimiter = source[offset++];
    if (!delimiter || delimiter === "\\" || delimiter === "\n") fail("invalid transform delimiter");
    const field = (): string => {
      let value = "";
      while (offset < source.length) {
        const character = source[offset++]!;
        if (character === delimiter) return value;
        if (character === "\\") {
          const next = source[offset++];
          if (next === undefined) break;
          value += `\\${next}`;
        } else value += character;
      }
      return fail("unterminated transform expression");
    };
    const patternSource = field();
    if (!patternSource) fail("empty transform pattern is unsupported");
    const replacement = field();
    const scope = new Set<"r" | "s" | "h">(["r", "s", "h"]);
    let occurrence = 1;
    let numbered = false;
    let global = false;
    let ignoreCase = false;
    let extended = false;
    while (offset < source.length && source[offset] !== ";") {
      const flag = source[offset++]!;
      if (flag === "g") global = true;
      else if (flag === "i") ignoreCase = true;
      else if (flag === "x") extended = true;
      else if (flag === "r" || flag === "s" || flag === "h") scope.add(flag);
      else if (flag === "R") scope.delete("r");
      else if (flag === "S") scope.delete("s");
      else if (flag === "H") scope.delete("h");
      else if ("0123456789".includes(flag)) {
        if (numbered) fail("multiple transform occurrence counts");
        numbered = true;
        let digits = flag;
        while (offset < source.length && "0123456789".includes(source[offset]!)) digits += source[offset++];
        occurrence = Number(digits);
        if (!Number.isSafeInteger(occurrence)) fail("invalid transform occurrence count");
      } else fail(`unsupported transform flag: ${flag}`);
    }
    const pattern = new Pattern(patternSource, extended, ignoreCase);
    for (let index = 0; index < replacement.length; index++) {
      if (replacement[index] !== "\\") continue;
      const next = replacement[++index];
      if (next && next >= "1" && next <= "9" && Number(next) > pattern.groupCount) fail("transform references an undefined capture group");
    }
    transforms.push({ pattern, replacement, global, occurrence, scope });
    if (source[offset] === ";") offset++;
  }
  if (!transforms.length) fail("empty transform expression");
  return transforms;
}

export class TransformedNames {
  private readonly budget: Budget;
  constructor(context: CommandContext, private readonly transforms: readonly NameTransform[], private readonly limits: ArchiveLimits) {
    this.budget = new Budget(context, {
      ...(Number.isFinite(limits.maxPatternSteps) ? { maxSteps: limits.maxPatternSteps } : {}),
      ...(Number.isFinite(limits.maxPathBytes) ? { maxBufferBytes: limits.maxPathBytes } : {}),
    });
  }
  async apply(name: string, scope: "r" | "s" | "h" = "r"): Promise<string> {
    for (const transform of this.transforms) {
      if (!transform.scope.has(scope)) continue;
      name = (await substitute(name, transform.pattern, transform.replacement, this.budget, transform.global, transform.occurrence)).text;
      checkPath(name, this.limits);
    }
    return name;
  }
}
