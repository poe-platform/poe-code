import { utf8ByteLength } from "safe-bash-query-engine/bytes";
import { MikeError, type NativeWork } from "./native-work.js";

export async function envsubst(text: string, options: readonly string[], work: NativeWork): Promise<string> {
  const errors: string[] = [];
  const fail = (message: string) => {
    if (options.includes("ff")) throw new MikeError(message);
    errors.push(message);
  };
  const expand = async (text: string, depth: number): Promise<string> => {
    work.depth(depth);
    const parts: string[] = [];
    let size = 0;
    const append = (part: string) => {
      size += utf8ByteLength(part);
      if (size > work.limits.maxScalarBytes) throw new MikeError("yq limit exceeded: maxScalarBytes");
      parts.push(part);
    };
    const nameChar = (char: string | undefined) => char !== undefined && (char >= "a" && char <= "z" || char >= "A" && char <= "Z" || char >= "0" && char <= "9" || char === "_");
    for (let at = 0; at < text.length;) {
      { const t = work.tick(); if (t) await t; }
      if (text[at] !== "$") {
        const end = text.indexOf("$", at);
        const next = end < 0 ? text.length : end;
        { const t = work.tick(next - at); if (t) await t; }
        append(text.slice(at, next)); at = next; continue;
      }
      at++;
      if (text[at] === "$") { append("$"); at++; continue; }
      const braced = text[at] === "{";
      if (braced) at++;
      const start = at;
      while (nameChar(text[at])) { at++; const t = work.tick(); if (t) await t; }
      const name = text.slice(start, at);
      if (!name) { if (braced) throw new MikeError("invalid envsubst variable"); append("$"); continue; }
      let alternative: string | undefined, operator = "", colon = false;
      if (braced && text[at] !== "}") {
        if (text[at] === ":") { colon = true; at++; }
        operator = text[at++] ?? "";
        if (!["-", "+", "?", "="].includes(operator)) throw new MikeError("invalid envsubst substitution");
        const begin = at;
        let nested = 0;
        while (at < text.length && (text[at] !== "}" || nested)) {
          { const t = work.tick(); if (t) await t; }
          if (text[at] === "$" && text[at + 1] === "{") { nested++; at++; }
          else if (text[at] === "}") nested--;
          at++;
        }
        alternative = text.slice(begin, at);
      }
      if (braced && text[at++] !== "}") throw new MikeError("unterminated envsubst variable");
      const value = Object.hasOwn(work.context.env, name) ? work.context.env[name] : undefined;
      const missing = value === undefined || colon && value === "";
      if (operator === "+") { append(!missing ? await expand(alternative!, depth + 1) : ""); continue; }
      if (missing && alternative !== undefined) {
        const replacement = await expand(alternative, depth + 1);
        if (operator === "?") fail(replacement || `variable \${${name}} not set`);
        else append(replacement);
        continue;
      }
      if (value === undefined && options.includes("nu")) fail(`variable \${${name}} not set`);
      if (value === "" && options.includes("ne")) fail(`variable \${${name}} set but empty`);
      append(value ?? "");
    }
    return parts.join("");
  };
  const result = await expand(text, 0);
  if (errors.length) throw new MikeError(errors.join("\n"));
  return result;
}
