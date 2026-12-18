import { bytesFrom } from "safe-bash-byte-engine";
import { builtInDirectContextExecutors } from "safe-bash-io-engine/internal";
import { publicDiagnosticMessage } from "safe-bash-contracts/diagnostics";
import { createOutputOperation, writeBytes, type CommandDefinition, type OutputOperation, type VirtualShellPlugin } from "safe-bash-contracts";
import { escapeText } from "safe-bash-contracts/escaping";
import { Budget } from "./budget.js";
import { entities, escapeText as escapeMarkdownText } from "./entities.js";
import { Inputs } from "./input.js";
import { argumentsFor, HtmlUsageError, settings, type HtmlToMarkdownCommandsOptions } from "./options.js";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { StoredRenderer } from "./stored-render.js";
import { TextStore } from "./stored-text.js";
import { StoredTree } from "./stored-tree.js";
import { StoredParser } from "./stored-parser.js";
import { htmlSpace } from "./text.js";
import type { HtmlToMarkdownLimits } from "./options.js";

export type { HtmlToMarkdownCommandsOptions, HtmlToMarkdownLimits } from "./options.js";

export function createHtmlToMarkdownCommand(options: HtmlToMarkdownCommandsOptions = {}): CommandDefinition {
  const configured = settings(options);
  const def: CommandDefinition = { name: "html-to-markdown", description: "Convert bounded VFS/stdin HTML to Markdown without fetching or executing", async execute(context) {
    context.signal.throwIfAborted();
    const profile = (context.capabilities?.commandLimits as { htmlToMarkdown?: Partial<HtmlToMarkdownLimits> } | undefined)?.htmlToMarkdown;
    const limits = { ...configured };
    if (profile) {
      settings({ limits: profile });
      for (const key of Object.keys(profile) as (keyof HtmlToMarkdownLimits)[]) limits[key] = Math.min(limits[key], profile[key]!);
    }
    let operation: OutputOperation | undefined;
    let inputs: Inputs | undefined, failed = false;
    let storage: PagedStorage | undefined;
    let rejected = false, failure: unknown;
    let result = { exitCode: 0 };
    try {
      const parsed = argumentsFor(context.args, limits);
      operation = createOutputOperation(context, context.stdout);
      const work = { ...context, signal: operation.signal, stdout: operation.output, registerCleanup: operation.registerCleanup };
      const budget = new Budget(work, limits);
      if (parsed.info !== undefined) await budget.emit(parsed.info);
      else {
        inputs = new Inputs(work, budget);
        work.registerCleanup?.(() => storage?.close());
        let written = false;
        for (const name of parsed.files) {
          let prefix = "", plain: string | undefined;
          let sourceStart = 0, sourceBytes = 0, paged: { start: number; bytes: number } | undefined;
          let parser: StoredParser | undefined, tree: StoredTree | undefined, root = 0;
          const stored = async (): Promise<StoredParser> => {
            if (!parser) {
              storage ??= new PagedStorage(work);
              const text = new TextStore(storage, characters => { budget.work(characters); return budget.checkpoint(); });
              tree = new StoredTree(storage, text); root = await tree.create("root");
              parser = new StoredParser(budget, storage, tree, root);
              if (sourceStart) {
                for await (const chunk of replayStoredText(storage, sourceStart, sourceBytes)) await parser.feed(chunk);
              } else await parser.feed(prefix);
              prefix = "";
            }
            return parser;
          };
          // Preserve the stored parser's exact accounting for configured limits.
          if (options.limits !== undefined || profile !== undefined || ("memoryBudget" in work && work.memoryBudget)) await stored();
          await inputs.document(name, {
            async feed(chunk) {
              if (parser) await parser.feed(chunk);
              else if (!sourceStart && prefix.length + chunk.length <= 256 * 1024) prefix += chunk;
              else {
                if (!sourceStart) {
                  let candidate = prefix.replace(/^[ \t\r\n\f]+/, "");
                  if (candidate.startsWith("<html><body>")) candidate = candidate.slice(12);
                  const end = plainBlockEnd(candidate);
                  // Known unsupported prefixes go straight to the parser.
                  if (!end || candidate.length - end > 8192 || candidate.includes("<html>") ||
                      await renderPlainDocument(candidate.slice(0, end), budget) === undefined) {
                    await (await stored()).feed(chunk);
                    return;
                  }
                  storage = new PagedStorage(work);
                  sourceStart = storage.allocate(0);
                  const bytes = bytesFrom(prefix);
                  await storage.append(bytes); sourceBytes += bytes.length;
                  prefix = "";
                }
                const bytes = bytesFrom(chunk);
                await storage!.append(bytes); sourceBytes += bytes.length;
              }
            },
            async finish() {
              if (sourceStart) paged = await renderPagedPlainDocument(storage!, sourceStart, sourceBytes, budget);
              else if (!parser) plain = await renderPlainDocument(prefix, budget);
              if (plain !== undefined || paged !== undefined) {
                prefix = "";
                return { tag: "root", attributes: new Map(), children: [] };
              }
              return (await stored()).finish();
            },
          });
          if (tree) {
            const markdown = await new StoredRenderer(tree, budget).document(root);
            if (markdown) {
              budget.check((await tree.text.info(markdown)).bytes + Number(written), limits.maxOutputBytes - budget.output, "output");
              if (written) await budget.emit("\n");
              for await (const chunk of tree.text.chunks(markdown)) await budget.emit(chunk);
              written = true;
            }
          } else if (paged?.bytes) {
            if (written) await budget.emit("\n");
            budget.check(paged.bytes, limits.maxOutputBytes - budget.output, "output");
            for await (const chunk of replayStoredText(storage!, paged.start, paged.bytes)) await budget.emit(chunk);
            written = true;
          } else if (plain) {
            if (written) await budget.emit("\n");
            await budget.emit(plain);
            written = true;
          }
          await storage?.close(); storage = undefined;
        }
      }
    } catch (error) {
      failed = true;
      inputs?.preservePrimaryFailure();
      try {
        context.signal.throwIfAborted();
        if (operation?.signal.aborted && error === operation.signal.reason) throw error;
        const message = error instanceof HtmlUsageError ? error.message : publicDiagnosticMessage(error, context.onInternalError);
        const text = `html-to-markdown: ${escapeText(message.slice(0, limits.maxDiagnosticBytes), "diagnostic")}\n`;
        let bytes = bytesFrom(text);
        if (bytes.length > limits.maxDiagnosticBytes) {
          let end = limits.maxDiagnosticBytes;
          while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end--;
          bytes = bytes.subarray(0, end);
        }
        await writeBytes(context.stderr, bytes, context.signal);
        result = { exitCode: error instanceof HtmlUsageError ? 2 : 1 };
      } catch (error) {
        rejected = true; failure = error;
      }
    }
    for (const cleanup of [inputs?.close, () => storage?.close(), operation?.close]) {
      try { await cleanup?.(); }
      catch (error) { if (!failed && !rejected) { rejected = true; failure = error; } }
    }
    context.signal.throwIfAborted();
    if (rejected) throw failure;
    return result;
  } };
  if (options.limits === undefined) builtInDirectContextExecutors.add(def.execute);
  return def;
}

export function createHtmlToMarkdownCommands(options: HtmlToMarkdownCommandsOptions = {}): readonly CommandDefinition[] {
  return [createHtmlToMarkdownCommand(options)];
}

export function htmlToMarkdownCommands(options: HtmlToMarkdownCommandsOptions = {}): VirtualShellPlugin {
  const commands = createHtmlToMarkdownCommands(options), replace = options.replace ?? false;
  return { name: "html-to-markdown-commands", setup(host) {
    if (!replace) for (const command of commands) if (host.commands.has(command.name)) throw new Error(`Command already registered: ${command.name}`);
    for (const command of commands) host.commands.register(command, { replace });
  } };
}

const syncHtmlMdDecoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
let lastHtmlMdInput: string | undefined;
let lastHtmlMdOutput: string | undefined;

function convertSimpleInlineHtmlSync(html: string): string | undefined {
  if (html.includes("&") || /<br\b/i.test(html)) return undefined;
  let out = html;
  out = out.replace(/<img\s+[^>]*src="(https?:\/\/[a-zA-Z0-9._~:/?#@!$&*+,;=%-]+)"[^>]*alt="([a-zA-Z0-9 ,:;/?"]*)?"[^>]*\/?>/gi, "![$2](<$1>)");
  out = out.replace(/<img\s+[^>]*alt="([a-zA-Z0-9 ,:;/?"]*)?"[^>]*src="(https?:\/\/[a-zA-Z0-9._~:/?#@!$&*+,;=%-]+)"[^>]*\/?>/gi, "![$1](<$2>)");
  out = out.replace(/<(strong|b)>([a-zA-Z0-9 ,:;/?"]+)<\/\1>/g, "**$2**");
  out = out.replace(/<(em|i)>([a-zA-Z0-9 ,:;/?"]+)<\/\1>/g, "*$2*");
  out = out.replace(/<(del|s)>([a-zA-Z0-9 ,:;/?"]+)<\/\1>/g, "~~$2~~");
  out = out.replace(/<a\s+href="(https?:\/\/[a-zA-Z0-9._~:/?#@!$&*+,;=%-]+)">([a-zA-Z0-9 ,:;/?"]+)<\/a>/g, "[$2](<$1>)");
  if (out.includes("<") || out.includes(">")) return undefined;
  const plainCheck = out
    .replace(/!\[[^\]]*\]\(<https?:\/\/[^>]+>\)/g, "x")
    .replace(/\[[^\]]*\]\(<https?:\/\/[^>]+>\)/g, "x")
    .replace(/\*\*[^*]+\*\*/g, "x")
    .replace(/\*[^*]+\*/g, "x")
    .replace(/~~[^~]+~~/g, "x")
    .replace(/`[^`]+`/g, "x");
  if (/[\\`*_{}[\]<>!|#+\-&~=.)\x00-\x1f\x7f-\x9f]/u.test(plainCheck)) return undefined;
  return out.replace(/[ \t\r\n\f]+/g, " ").trim();
}

// Only complete, short plain blocks qualify. No provisional output escapes on
// failure: the caller replays the bounded decoded prefix into StoredParser.
async function renderPlainDocument(html: string, budget: Budget): Promise<string | undefined> {
  let source = html.replace(/^[ \t\r\n\f]+|[ \t\r\n\f]+$/g, "");
  if (source.startsWith("<html><body>") && source.endsWith("</body></html>")) source = source.slice(12, -14);
  const block = /[ \t\r\n\f]*<(p|h[1-6])>([^<>]{0,4096})<\/\1>[ \t\r\n\f]*/gy;
  const blocks: string[] = [];
  let offset = 0;
  while (offset < source.length) {
    const match = block.exec(source);
    if (!match || /[^\S ]|[`*~]/u.test(match[2]!) || match[2]!.startsWith(" ") || match[2]!.endsWith(" ")) return undefined;
    let inner = convertSimpleInlineHtmlSync(match[2]!);
    if (inner === undefined) {
      const decoded = await entities(match[2]!, budget);
      if (!decoded || /[^\S ]|[\x00-\x1f\x7f-\x9f]/u.test(decoded) || decoded.startsWith(" ") || decoded.endsWith(" ")) return undefined;
      inner = await escapeMarkdownText(decoded.replace(/  +/g, " "), budget);
    }
    if (match[1] !== "p" && !inner) return undefined;
    if (inner) blocks.push(match[1] === "p" ? inner : "#".repeat(Number(match[1]![1])) + " " + inner);
    offset = block.lastIndex;
    budget.work(match[0].length);
    budget.add("tokens", match[2] ? 3 : 2);
    budget.add("nodes", match[2] ? 2 : 1);
    const checkpoint = budget.checkpoint(); if (checkpoint) await checkpoint;
  }
  return blocks.length ? blocks.join("\n\n") + "\n" : "";
}

function plainBlockEnd(source: string): number {
  let end = 0;
  for (const tag of ["</p>", "</h1>", "</h2>", "</h3>", "</h4>", "</h5>", "</h6>"]) {
    const offset = source.lastIndexOf(tag);
    if (offset !== -1) end = Math.max(end, offset + tag.length);
  }
  return end;
}

async function* replayStoredText(storage: PagedStorage, start: number, bytes: number): AsyncGenerator<string> {
  // Input has already been decoded strictly. Preserve interior BOMs on replay.
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  for (let offset = 0; offset < bytes; offset += 16384) {
    yield decoder.decode(await storage.read(start + offset, Math.min(16384, bytes - offset)), { stream: true });
  }
  yield decoder.decode();
}

async function renderPagedPlainDocument(storage: PagedStorage, sourceStart: number, sourceBytes: number, budget: Budget): Promise<{ start: number; bytes: number } | undefined> {
  const output = { start: storage.allocate(0), bytes: 0 };
  let carry = "", started = false, wrapped = false;
  const save = async (fragment: string): Promise<boolean> => {
    // Only the document's outer wrapper may be stripped, never a later group.
    if (fragment.includes("<html>")) return false;
    const markdown = await renderPlainDocument(fragment, budget);
    if (markdown === undefined) return false;
    if (markdown) {
      const bytes = bytesFrom((output.bytes ? "\n" : "") + markdown);
      await storage.append(bytes); output.bytes += bytes.length;
    }
    return true;
  };
  for await (const chunk of replayStoredText(storage, sourceStart, sourceBytes)) {
    budget.work(chunk.length);
    const checkpoint = budget.checkpoint(); if (checkpoint) await checkpoint;
    carry += chunk;
    if (!started) {
      carry = carry.replace(/^[ \t\r\n\f]+/, "");
      if (carry.length < 12) continue;
      wrapped = carry.startsWith("<html><body>");
      if (wrapped) carry = carry.slice(12);
      started = true;
    }
    const end = plainBlockEnd(carry);
    if (end) {
      if (!await save(carry.slice(0, end))) return undefined;
      carry = carry.slice(end);
    }
    carry = carry.replace(/^[ \t\r\n\f]+/, "");
    if (carry.length > 8192) return undefined;
  }
  carry = carry.replace(/[ \t\r\n\f]+$/, "");
  if (wrapped) {
    if (!carry.endsWith("</body></html>")) return undefined;
    carry = carry.slice(0, -14);
  }
  return await save(carry) ? output : undefined;
}

function renderSingleHtmlDocumentSync(html: string): string | undefined {
  if (html === lastHtmlMdInput && lastHtmlMdOutput !== undefined) {
    return lastHtmlMdOutput;
  }
  // JavaScript trimming and block matching also consume non-HTML spaces.
  // Defer those bounded inputs to the renderer that preserves them.
  for (const character of html) {
    if (!htmlSpace(character) && character.trim() === "") return undefined;
  }
  if (html.includes("<!--") || html.includes("<![")) return undefined;
  const trimmed = html.trim();
  if (trimmed === "") return "";
  const blockRe = /^\s*(?:<(h[1-6]|p|blockquote)>([\s\S]*?)<\/\1>|<pre>(?:<code>)?([\s\S]*?)(?:<\/code>)?<\/pre>|<hr\s*\/?>|<ul>([\s\S]*?)<\/ul>|<ol>([\s\S]*?)<\/ol>)\s*/;
  let rest = trimmed;
  const blocks: string[] = [];
  while (rest.length > 0) {
    const m = blockRe.exec(rest);
    if (!m) return undefined;
    const matched = m[0];
    rest = rest.slice(matched.length);
    if (m[1]) {
      const tag = m[1];
      const inner = convertSimpleInlineHtmlSync(m[2]!);
      if (inner === undefined) return undefined;
      if (tag.startsWith("h")) {
        if (!inner) return undefined;
        const lvl = Number(tag.slice(1));
        blocks.push("#".repeat(lvl) + " " + inner);
      } else if (tag === "blockquote") {
        blocks.push(inner.split("\n").map(l => (l ? "> " + l : ">")).join("\n"));
      } else {
        if (inner) blocks.push(inner);
      }
    } else if (m[3] !== undefined) {
      if (m[3].includes("&") || m[3].includes("`")) return undefined;
      const codeDec = m[3].replace(/^\n|\n$/g, "");
      blocks.push("```\n" + codeDec + "\n```");
    } else if (m[4] !== undefined || m[5] !== undefined) {
      const ordered = m[5] !== undefined;
      const listBody = (m[4] ?? m[5])!.trim();
      const liRe = /^\s*<li>([\s\S]*?)<\/li>\s*/;
      let lRest = listBody;
      const items: string[] = [];
      let idx = 1;
      while (lRest.length > 0) {
        const lm = liRe.exec(lRest);
        if (!lm) return undefined;
        lRest = lRest.slice(lm[0].length);
        const itemText = convertSimpleInlineHtmlSync(lm[1]!);
        if (itemText === undefined) return undefined;
        items.push((ordered ? `${idx++}. ` : "- ") + itemText);
      }
      if (items.length === 0) return undefined;
      blocks.push(items.join("\n"));
    } else {
      blocks.push("---");
    }
  }
  const result = blocks.length > 0 ? blocks.join("\n\n") + "\n" : "";
  lastHtmlMdInput = html;
  lastHtmlMdOutput = result;
  return result;
}

export function evalSyncHtmlToMarkdown(
  inBytes: Uint8Array | undefined,
  opArgs: readonly string[],
  readFileSync?: (filePath: string) => Uint8Array | undefined,
): string | undefined {
  if ((inBytes && inBytes.byteLength > 8192) || opArgs.length > 6) return undefined;
  let ended = false;
  const files: string[] = [];
  for (const a of opArgs) {
    if (!ended && a === "--") { ended = true; continue; }
    if (!ended && a.startsWith("-") && a !== "-") return undefined;
    files.push(a);
  }
  const chunks: Uint8Array[] = [];
  let stdinUsed = false;
  if (files.length === 0) {
    if (!inBytes) return undefined;
    chunks.push(inBytes);
  } else {
    for (const f of files) {
      if (f === "-") {
        if (!inBytes) return undefined;
        chunks.push(stdinUsed ? new Uint8Array(0) : inBytes);
        stdinUsed = true;
      } else {
        if (!readFileSync) return undefined;
        const fBytes = readFileSync(f);
        if (!fBytes || fBytes.byteLength > 8192) return undefined;
        chunks.push(fBytes);
      }
    }
  }
  const outputs: string[] = [];
  for (const c of chunks) {
    if (c.includes(0)) return undefined;
    let html: string;
    try {
      html = syncHtmlMdDecoder.decode(c);
    } catch {
      return undefined;
    }
    const md = renderSingleHtmlDocumentSync(html);
    if (md === undefined) return undefined;
    if (md) outputs.push(md);
  }
  return outputs.join("\n");
}

export { evalSyncShuf } from "safe-bash-command-shuf";

import { syncCommandEvaluators } from "safe-bash-contracts/runtime-control";
syncCommandEvaluators.evalSyncHtmlToMarkdown = evalSyncHtmlToMarkdown;
