import { EreSyntaxError } from "safe-bash-regex-engine/ere/errors";
import type { EreLedger } from "safe-bash-regex-engine/ere/limits";
import type { EreFragment } from "safe-bash-regex-engine/ere/types";

export const findRegexTypes = ["findutils-default", "ed", "emacs", "gnu-awk", "grep", "posix-awk", "awk", "posix-basic", "posix-egrep", "egrep", "posix-extended", "posix-minimal-basic", "sed"];

/** GNU find's dialect spelling, lowered to the budgeted ERE grammar. Literal
 * fragments keep user escapes separate from the whole-path wrapper's syntax. */
export async function translateFindRegex(pattern: string, type: string, ledger: EreLedger, signal: AbortSignal, insensitive: boolean): Promise<EreFragment[]> {
  const emacs = type === "findutils-default" || type === "emacs";
  const basic = ["ed", "sed", "grep", "posix-basic", "posix-minimal-basic"].includes(type);
  const minimal = type === "posix-minimal-basic";
  const escapedGroups = emacs || basic;
  const awk = ["awk", "gnu-awk", "posix-awk"].includes(type);
  const gnu = type !== "awk" && type !== "posix-awk";
  const newlineAlternative = ["grep", "egrep", "posix-egrep"].includes(type);
  const intervals = !emacs && type !== "awk";
  const ordinaryInvalidInterval = awk || type === "egrep" || type === "posix-egrep";
  const invalidLeadingRepeat = type === "posix-extended" || type === "posix-awk";
  // Fragments, bracket/interval copies and the wrapper are admitted before any
  // allocation. The engine admits its flattened source and compiled program.
  ledger.charge("allocationUnits", pattern.length * 16 + 32, signal);
  const fragments: EreFragment[] = [{ text: "^(?:", literal: false }];
  let depth = 0, branchStart = true;
  for (let at = 0; at < pattern.length;) {
    ledger.chargeWork(1, signal);
    { const pending = ledger.checkpoint(signal); if (pending) await pending; }
    const begin = at;
    let character = String.fromCodePoint(pattern.codePointAt(at)!);
    at += character.length;
    const escaped = character === "\\";
    if (escaped) {
      if (at === pattern.length) throw new EreSyntaxError("trailing escape", begin);
      character = String.fromCodePoint(pattern.codePointAt(at)!);
      at += character.length;
    }
    if (!escaped && character === "[") {
      fragments.push({ text: "[", literal: false });
      if (pattern[at] === "^") { fragments.push({ text: "^", literal: false }); at++; }
      let first = true, closed = false;
      while (at < pattern.length) {
        ledger.chargeWork(1, signal);
        { const pending = ledger.checkpoint(signal); if (pending) await pending; }
        const member = String.fromCodePoint(pattern.codePointAt(at)!);
        at += member.length;
        if (member === "]" && !first) {
          fragments.push({ text: "]", literal: false }); closed = true; break;
        }
        first = false;
        if (member === "\\" && awk) {
          if (at === pattern.length) throw new EreSyntaxError("trailing bracket escape", at - 1);
          const quoted = String.fromCodePoint(pattern.codePointAt(at)!);
          at += quoted.length;
          fragments.push({ text: quoted, literal: true });
        } else if (member === "[" && (pattern[at] === "." || pattern[at] === "=" || !emacs && pattern[at] === ":")) {
          const start = at - 1, marker = pattern[at++]!;
          while (at < pattern.length && !(pattern[at] === marker && pattern[at + 1] === "]")) {
            ledger.chargeWork(1, signal);
            { const pending = ledger.checkpoint(signal); if (pending) await pending; }
            at++;
          }
          if (at === pattern.length) throw new EreSyntaxError("unclosed bracket expression", start);
          at += 2;
          let text = pattern.slice(start, at);
          // GNU RE_ICASE treats upper/lower as alpha, including uncased letters.
          // Lower only parsed classes so escaped text and Emacs syntax stay literal.
          if (insensitive && (text === "[:upper:]" || text === "[:lower:]")) text = "[:alpha:]";
          fragments.push({ text, literal: false });
        } else fragments.push({ text: member, literal: member === "[" });
      }
      if (!closed) throw new EreSyntaxError("unclosed bracket expression", begin);
      branchStart = false;
      continue;
    }
    if ((character === "(" || character === ")") && escaped === escapedGroups) {
      if (character === "(") { depth++; branchStart = true; }
      else if (depth > 0) { depth--; branchStart = false; }
      else if (escapedGroups) throw new EreSyntaxError("unmatched closing group", begin);
      else { fragments.push({ text: ")", literal: true }); branchStart = false; continue; }
      fragments.push({ text: character, literal: false });
    } else if (character === "|" && !minimal && escaped === escapedGroups || character === "\n" && !escaped && newlineAlternative) {
      fragments.push({ text: "|", literal: false }); branchStart = true;
    } else if (character === "{" && intervals && escaped === basic) {
      let end = at, minimum = "", maximum = "";
      while (end < pattern.length && pattern[end]! >= "0" && pattern[end]! <= "9") {
        ledger.chargeWork(1, signal);
        { const pending = ledger.checkpoint(signal); if (pending) await pending; }
        minimum += pattern[end++];
      }
      const comma = pattern[end] === ",";
      if (comma) {
        end++;
        while (end < pattern.length && pattern[end]! >= "0" && pattern[end]! <= "9") {
          ledger.chargeWork(1, signal);
          { const pending = ledger.checkpoint(signal); if (pending) await pending; }
          maximum += pattern[end++];
        }
      }
      const closing = basic ? "\\}" : "}";
      if (pattern.startsWith(closing, end) && (minimum.length > 0 || comma)) {
        if (branchStart || Number(minimum) > 32767 || Number(maximum) > 32767 || comma && maximum !== "" && Number(maximum) < Number(minimum)) {
          throw new EreSyntaxError("invalid interval", begin);
        }
        fragments.push({ text: `{${minimum || "0"}${comma ? `,${maximum}` : ""}}`, literal: false });
        at = end + closing.length;
      } else if (ordinaryInvalidInterval) { fragments.push({ text: "{", literal: true }); branchStart = false; }
      else throw new EreSyntaxError("invalid interval", begin);
    } else if (character === "*" && !escaped || (character === "+" || character === "?") && !minimal && escaped === basic) {
      if (branchStart && invalidLeadingRepeat) throw new EreSyntaxError("repetition without operand", begin);
      // GNU egrep ignores a leading duplication operator; the context-dependent
      // dialects instead treat it as an ordinary character.
      if (branchStart && (type === "egrep" || type === "posix-egrep")) continue;
      fragments.push({ text: character, literal: branchStart }); branchStart = false;
    } else if (!escaped && (character === "^" || character === "$")) {
      const end = at === pattern.length || pattern.startsWith(escapedGroups ? "\\)" : ")", at)
        || !minimal && pattern.startsWith(escapedGroups ? "\\|" : "|", at)
        || newlineAlternative && pattern[at] === "\n";
      const anchor = !escapedGroups || (character === "^" ? branchStart : end);
      fragments.push({ text: character, literal: !anchor }); branchStart = false;
    } else if (!escaped && character === ".") {
      fragments.push({ text: type === "emacs" ? "[^\n]" : ".", literal: false }); branchStart = false;
    } else if (escaped && (gnu && "sSwWbB<>".includes(character) || type !== "awk" && character >= "1" && character <= "9")) {
      fragments.push({ text: `\\${character}`, literal: false }); branchStart = false;
    } else if (escaped && gnu && (character === "`" || character === "'")) {
      fragments.push({ text: character === "`" ? "^" : "$", literal: false }); branchStart = false;
    } else {
      fragments.push({ text: character, literal: true }); branchStart = false;
    }
  }
  if (depth !== 0) throw new EreSyntaxError("unclosed group", pattern.length);
  fragments.push({ text: ")$", literal: false });
  return fragments;
}
