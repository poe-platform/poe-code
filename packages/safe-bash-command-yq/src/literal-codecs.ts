import type { Scalar } from "yaml";
import type { YamlModule } from "./nodes.js";
import { utf8ByteLength } from "safe-bash-query-engine/bytes";
import { MikeError, type NativeWork } from "./native-work.js";

type Value = null | boolean | number | string | Scalar | Value[] | { [key: string]: Value };

// These codecs read data, never execute Lua or resolve HCL environment/file calls.
export async function decodeLiteral(text: string, format: "hcl" | "lua", yaml: YamlModule, work: NativeWork): Promise<Value> {
  let offset = 0, nodes = 0;
  const fail = (): never => { throw new MikeError(`invalid ${format} input at offset ${offset}`); };
  const admit = (depth: number) => {
    work.depth(depth);
    if (++nodes > work.limits.maxParserNodes) throw new MikeError("yq limit exceeded: maxParserNodes");
  };
  const step = async () => { const pause = work.tick(); if (pause) await pause; };
  const skip = async () => {
    while (offset < text.length) {
      await step();
      if (" \t\r\n".includes(text[offset]!)) { offset++; continue; }
      const line = format === "lua" ? text.startsWith("--", offset) : text[offset] === "#" || text.startsWith("//", offset);
      const open = format === "lua" ? "--[[" : "/*";
      if (text.startsWith(open, offset)) {
        offset += open.length;
        const close = format === "lua" ? "]]" : "*/";
        while (offset < text.length && !text.startsWith(close, offset)) { await step(); offset++; }
        if (offset === text.length) fail();
        offset += close.length;
      } else if (line) {
        while (offset < text.length && text[offset] !== "\n") { await step(); offset++; }
      } else break;
    }
  };
  const take = async (token: string) => {
    await skip();
    if (!text.startsWith(token, offset)) return false;
    offset += token.length;
    return true;
  };
  const expectToken = async (token: string) => { if (!await take(token)) fail(); };
  const string = async (): Promise<string> => {
    const quote = text[offset++]!;
    let result = "";
    while (offset < text.length) {
      await step();
      let char = text[offset++]!;
      if (char === quote) {
        if (utf8ByteLength(result) > work.limits.maxScalarBytes) throw new MikeError("yq limit exceeded: maxScalarBytes");
        return result;
      }
      if (char === "\\") {
        char = text[offset++] ?? fail();
        const escapes: Record<string, string> = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", '"': '"', "'": "'", "\\": "\\" };
        if (Object.hasOwn(escapes, char)) char = escapes[char]!;
        else if (char === "u" || char === "U") {
          const size = char === "u" ? 4 : 8;
          const digits = text.slice(offset, offset + size);
          if (digits.length !== size || !Array.from(digits).every(c => "0123456789abcdefABCDEF".includes(c))) fail();
          const code = Number.parseInt(digits, 16);
          if (code > 0x10ffff) fail();
          char = String.fromCodePoint(code); offset += size;
        } else fail();
      } else if (char === "\n" || char === "\r") fail();
      result += char;
      if (result.length > work.limits.maxScalarBytes) throw new MikeError("yq limit exceeded: maxScalarBytes");
    }
    return fail();
  };
  const word = async (): Promise<string> => {
    await skip();
    const start = offset;
    while (offset < text.length && !" \t\r\n{}[]=,:;\"'()".includes(text[offset]!)) {
      if (text[offset] === "#" || text.startsWith("//", offset) || text.startsWith("/*", offset)) break;
      await step(); offset++;
    }
    if (offset === start) fail();
    if (offset - start > work.limits.maxScalarBytes) throw new MikeError("yq limit exceeded: maxScalarBytes");
    return text.slice(start, offset);
  };
  const key = async (depth: number): Promise<string> => {
    await skip(); admit(depth);
    return text[offset] === '"' || format === "lua" && text[offset] === "'" ? string() : word();
  };
  const body = async (depth: number, nested: boolean): Promise<Value> => {
    admit(depth);
    const result: Record<string, Value> = Object.create(null);
    while (true) {
      await skip();
      if (nested && await take("}")) return result;
      if (offset === text.length) { if (nested) fail(); return result; }
      const name = await key(depth + 1);
      if (await take("=")) {
        if (Object.hasOwn(result, name)) fail();
        result[name] = await value(depth + 1);
      } else {
        const labels: string[] = [];
        while (!await take("{")) {
          labels.push(await key(depth + labels.length + 2));
        }
        const child = await body(depth + labels.length + 1, true);
        let target = result;
        for (const label of [name, ...labels]) {
          if (!Object.hasOwn(target, label)) { admit(depth + 1); target[label] = Object.create(null) as Value; }
          const next = target[label];
          if (next === null || typeof next !== "object" || Array.isArray(next)) fail();
          target = next as Record<string, Value>;
        }
        Object.assign(target, child);
      }
    }
  };
  const value = async (depth: number): Promise<Value> => {
    await skip(); admit(depth);
    if (text[offset] === '"' || format === "lua" && text[offset] === "'") {
      const node = new yaml.Scalar(await string());
      node.type = "QUOTE_DOUBLE";
      return node;
    }
    if (format === "hcl" && await take("[")) {
      const result: Value[] = [];
      if (await take("]")) return result;
      do {
        result.push(await value(depth + 1));
        if (await take("]")) return result;
        await expectToken(",");
      } while (!await take("]"));
      return result;
    }
    if (await take("{")) {
      const result: Record<string, Value> = Object.create(null);
      let position = 1;
      while (!await take("}")) {
        await skip();
        let name: string;
        if (format === "lua" && await take("[")) {
          const parsed = await value(depth + 1);
          const index = yaml.isScalar(parsed) ? parsed.value : parsed;
          if (typeof index !== "string" && typeof index !== "number") fail();
          name = String(index);
          await expectToken("]"); await expectToken("=");
        } else {
          const saved = offset;
          if (text[offset] !== "{" && text[offset] !== "[") {
            name = await key(depth + 1);
            if (!await take("=") && !(format === "hcl" && await take(":"))) {
              if (format === "hcl") fail();
              offset = saved; name = String(position++);
            }
          } else {
            if (format === "hcl") fail();
            name = String(position++);
          }
        }
        const child = await value(depth + 1);
        if (format === "lua" && child === null) delete result[name];
        else result[name] = child;
        if (await take("}")) break;
        const separated = await take(",") || format === "lua" && await take(";");
        if (format === "lua" && !separated) fail();
      }
      const keys = Object.keys(result);
      if (format === "lua" && keys.every((name, index) => name === String(index + 1))) return keys.map(name => result[name]!);
      return result;
    }
    const token = await word();
    if (token === "true") return true;
    if (token === "false") return false;
    if (token === (format === "lua" ? "nil" : "null")) return null;
    if (token.length && Number.isFinite(Number(token))) {
      const digits = token.startsWith("-") || token.startsWith("+") ? token.slice(1) : token;
      const integer = digits.length > 0 && Array.from(digits).every(char => "0123456789".includes(char));
      const node = new yaml.Scalar(format === "hcl" && integer ? BigInt(token) : Number(token));
      node.source = token;
      return node;
    }
    // HCL traversals remain expressions, matching yq's decoder. Lua identifiers
    // would require an interpreter, so reject them instead of executing code.
    if (format === "hcl") return token;
    return fail();
  };
  let result: Value;
  if (format === "hcl") result = await body(0, false);
  else {
    if (await word() !== "return") fail();
    result = await value(0);
    await take(";");
  }
  await skip();
  if (offset !== text.length) fail();
  return result;
}
