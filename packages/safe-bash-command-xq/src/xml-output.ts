import { PagedStorage } from "@poe-code/safe-fs/storage";
import { resolveFusePath } from "@poe-code/safe-fs/runtime-core";
import { FsError, type CommandContext } from "safe-bash-contracts";
import { writeFileOutput } from "safe-bash-contracts/filesystem-output-budget";
import { writeDiagnostic } from "safe-bash-contracts/escaping";
import { pathOf } from "safe-bash-io-engine/internal";
import { Budget, JqError, resolveJqLimits, type Json } from "safe-bash-query-engine/limits";
import { isNumber, numberText } from "safe-bash-query-engine/numbers";
import { jsonValues } from "safe-bash-query-engine/input";
import { XmlBudget, XmlQueryError, XmlQueryLimitError } from "safe-bash-xml-engine/limits";

async function* xmlText(value: Json, root: string | undefined, budget: XmlBudget): AsyncGenerator<string> {
  let nodes = 0, attributes = 0;
  async function name(value: string): Promise<void> {
    await budget.tick(value.length);
    // XML 1.0 Name characters, including namespace separators.
    let first = true;
    for (const character of value) {
      const p = character.codePointAt(0)!;
      const start = p === 58 || p === 95 || (p >= 65 && p <= 90) || (p >= 97 && p <= 122)
        || (p >= 0xc0 && p <= 0xd6) || (p >= 0xd8 && p <= 0xf6) || (p >= 0xf8 && p <= 0x2ff)
        || (p >= 0x370 && p <= 0x37d) || (p >= 0x37f && p <= 0x1fff) || (p >= 0x200c && p <= 0x200d)
        || (p >= 0x2070 && p <= 0x218f) || (p >= 0x2c00 && p <= 0x2fef) || (p >= 0x3001 && p <= 0xd7ff)
        || (p >= 0xf900 && p <= 0xfdcf) || (p >= 0xfdf0 && p <= 0xfffd) || (p >= 0x10000 && p <= 0xeffff);
      if (!(start || !first && (p === 45 || p === 46 || p === 0xb7 || (p >= 48 && p <= 57)
        || (p >= 0x300 && p <= 0x36f) || (p >= 0x203f && p <= 0x2040)))) {
        throw new XmlQueryError("invalid XML output name", 1);
      }
      first = false;
    }
    if (first) throw new XmlQueryError("empty XML output name", 1);
  }
  async function* escaped(text: string, attribute = false): AsyncGenerator<string> {
    let part = "";
    for (const character of text) {
      const pending = budget.tick(); if (pending) await pending;
      const p = character.codePointAt(0)!;
      if (!(p === 9 || p === 10 || p === 13 || (p >= 32 && p <= 0xd7ff) || (p >= 0xe000 && p <= 0xfffd) || p >= 0x10000)) {
        throw new XmlQueryError("invalid XML output character", 1);
      }
      part += character === "&" ? "&amp;" : character === "<" ? "&lt;" : character === ">" ? "&gt;"
        : attribute && character === '"' ? "&quot;" : attribute && character === "\n" ? "&#10;"
        : character === "\r" ? "&#13;" : attribute && character === "\t" ? "&#9;" : character;
      if (part.length >= 4096) { yield part; part = ""; }
    }
    if (part) yield part;
  }
  async function* element(key: string, value: Json, depth: number, namespaces: ReadonlySet<string>): AsyncGenerator<string> {
    await budget.tick();
    if (depth > budget.limits.maxDepth) throw new XmlQueryLimitError("maxDepth");
    if (Array.isArray(value)) {
      for (const item of value) yield* element(key, item, depth, namespaces);
      return;
    }
    if (++nodes > budget.limits.maxNodes) throw new XmlQueryLimitError("maxNodes");
    await name(key);
    const entries = value !== null && typeof value === "object" && !isNumber(value) ? Object.entries(value) : [];
    const children: [string, Json][] = [];
    let text: Json = isNumber(value) ? numberText(value) : typeof value === "object" ? null : value;
    yield "  ".repeat(depth - 1) + "<" + key;
    let elementAttributes = 0;
    let scope = namespaces;
    for (const [key, item] of entries) {
      await budget.tick();
      if (key === "#text") text = item;
      else if (key.startsWith("@")) {
        const namespaceMap = key === "@xmlns" && item !== null && typeof item === "object" && !Array.isArray(item) && !isNumber(item);
        const declarations: [string, Json][] = namespaceMap ? Object.entries(item) : [[key.slice(1), item]];
        for (const [key, item] of declarations) {
          const attribute = namespaceMap ? key ? "xmlns:" + key : "xmlns" : key;
          if (++attributes > budget.limits.maxAttributes) throw new XmlQueryLimitError("maxAttributes");
          if (++elementAttributes > budget.limits.maxAttributesPerElement) throw new XmlQueryLimitError("maxAttributesPerElement");
          if (attribute === "xmlns" || attribute.startsWith("xmlns:")) {
            const prefix = attribute === "xmlns" ? "" : attribute.slice(6);
            if (!scope.has(prefix)) scope = new Set([...scope, prefix]);
            if (scope.size > budget.limits.maxNamespaces) throw new XmlQueryLimitError("maxNamespaces");
          }
          await name(attribute);
          yield " " + attribute + '="';
          yield* escaped(isNumber(item) ? numberText(item) : String(item), true);
          yield '"';
        }
      } else children.push([key, item]);
    }
    yield children.length ? ">\n" : ">";
    for (const [key, item] of children) yield* element(key, item, depth + 1, scope);
    if (text !== null) yield* escaped(isNumber(text) ? numberText(text) : String(text));
    if (children.length) yield "  ".repeat(depth - 1);
    yield "</" + key + ">" + (depth > 1 ? "\n" : "");
  }
  if (root !== undefined) yield* element(root, value, 1, new Set(["xml"]));
  else {
    if (value === null || typeof value !== "object" || Array.isArray(value) || isNumber(value)) {
      throw new XmlQueryError("cannot represent non-object types at top level; use --xml-root=name", 1);
    }
    for (const [key, item] of Object.entries(value)) yield* element(key, item, 1, new Set(["xml"]));
  }
  yield "\n";
}

export async function xmlOutput(
  context: CommandContext, budget: XmlBudget, root: string | undefined, file: string | undefined,
  query: (context: CommandContext) => Promise<{ exitCode: number }>,
): Promise<{ exitCode: number }> {
  const storage = new PagedStorage(context);
  const start = storage.allocate(0);
  let size = 0, sinkFailed = false, failed = false;
  let original: Awaited<ReturnType<typeof resolveFusePath>> | undefined;
  try {
    if (file !== undefined) {
      if (!context.fs.publish) throw new XmlQueryError("in-place update requires atomic FUSE publication", 2);
      original = await resolveFusePath(context.fs, pathOf(context, file), { signal: context.signal });
      if (original.attr.type !== "file" || original.attr.nlink !== 1n || !original.attr.revision) {
        throw new XmlQueryError("in-place update requires a singly linked regular file with atomic revisions", 2);
      }
    }
    const result = await query({ ...context, stdout: { async write(bytes) {
      for (let offset = 0; offset < bytes.length; offset += 16384) {
        const chunk = bytes.subarray(offset, offset + 16384);
        await budget.tick(chunk.length);
        await storage.append(chunk);
        size += chunk.length;
      }
    } } });
    if (file !== undefined && result.exitCode !== 0) return result;
    const source = (async function* () {
      for (let offset = 0; offset < size; offset += 16384) {
        await budget.tick();
        yield await storage.read(start + offset, Math.min(16384, size - offset));
      }
    })();
    const jsonBudget = new Budget(resolveJqLimits({ maxInputBytes: Math.max(1, size), maxDepth: budget.limits.maxDepth * 2 + 2, maxSteps: budget.limits.maxSteps }), context.signal);
    const output = (async function* () {
      const encoder = new TextEncoder();
      let results = 0;
      for await (const value of jsonValues(source, jsonBudget)) {
        budget.results(++results);
        for await (const text of xmlText(value, root, budget)) {
          // Names/indentation can be large too; keep backing writes bounded.
          for (let offset = 0; offset < text.length;) {
            let end = Math.min(text.length, offset + 4096);
            if (end < text.length && text.charCodeAt(end - 1) >= 0xd800 && text.charCodeAt(end - 1) <= 0xdbff) end--;
            const bytes = encoder.encode(text.slice(offset, end));
            await budget.tick(bytes.length);
            budget.outputBytes += bytes.length;
            if (budget.outputBytes > budget.limits.maxOutputBytes) throw new XmlQueryLimitError("maxOutputBytes");
            offset = end;
            if (file !== undefined) await writeFileOutput(context, bytes, async () => {});
            yield bytes;
          }
        }
      }
    })();
    if (original) {
      const binding = original.ancestors.at(-1)!;
      const published = await context.fs.publish!(binding.parent, binding.name, output, {
        expected: original.attr.revision!, ancestors: original.ancestors, signal: context.signal,
        ...(original.attr.mode === undefined ? {} : { mode: original.attr.mode & 0o7777 }),
      });
      await context.fs.forget(published.ino, 1);
    } else {
      for await (const bytes of output) {
        try { await context.stdout.write(bytes); }
        catch (error) { sinkFailed = true; throw error; }
      }
    }
    return result;
  } catch (error) {
    failed = true;
    context.signal.throwIfAborted();
    if (sinkFailed || !(error instanceof XmlQueryError || error instanceof JqError || error instanceof FsError)) throw error;
    await writeDiagnostic(context.stderr, `xq: ${error.message.slice(0, 1000)}\n`, context.signal);
    return { exitCode: error instanceof XmlQueryError ? error.status : error instanceof JqError ? error.exitCode : 2 };
  } finally {
    try { await original?.forget(); }
    finally { await storage.close().catch(error => { if (!failed) throw error; }); }
  }
}
