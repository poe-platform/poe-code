import { builtInDirectContextExecutors } from "safe-bash-io-engine/internal";
import type { XmlElement } from "@poe-code/safe-fs/core";
import type { CommandDefinition } from "safe-bash-contracts";
import { resolveXmlQueryLimits, type XmlCommandsOptions } from "safe-bash-xml-engine/limits";
import { parseXmlSteps, XmlLimitError } from "@poe-code/safe-fs/core";
import { createCommandArguments, getCommandArguments, writeBytes, type CommandContext } from "safe-bash-contracts";
import { readXmlChunks } from "safe-bash-xml-engine/io";
import { yieldTurn } from "safe-bash-contracts/yield";
import { shellValueByteLength } from "safe-bash-contracts/value";
import { writeDiagnostic } from "safe-bash-contracts/escaping";
import { pathOf } from "safe-bash-io-engine/internal";
import { interruptible } from "safe-bash-query-engine/limits";
import { XmlBudget, XmlQueryError, XmlQueryLimitError, type XmlQueryLimits } from "safe-bash-xml-engine/limits";
import { executeJq } from "safe-bash-command-jq/jq";
import { resolveJqLimits } from "safe-bash-query-engine/limits";
import { storedXmlToJson } from "safe-bash-xml-engine/json";
import { StoredXmlDocument } from "safe-bash-xml-engine/stored-document";
import { xqOptions } from "./options.js";
import { xmlOutput } from "./xml-output.js";
const runtime = { yieldTurn, pathOf, interruptible, writeDiagnostic };
async function executeXq(
  context: CommandContext,
  limits: XmlQueryLimits
): Promise<{ exitCode: number }> {
  const budget = new XmlBudget(limits, context.signal, yieldTurn);
  let active: StoredXmlDocument | undefined;
  let activeItems: ReturnType<typeof StoredXmlDocument.parseItems> | undefined;
  let completed = false, executionStarted = false;
  let conversionFailure: XmlQueryError | undefined;
  try {
    const carrier = getCommandArguments(context);
    for (let index = 0; index < carrier.args.length; index++) {
      if (shellValueByteLength(carrier.values[index]!) > limits.maxInputBytes)
        throw new XmlQueryLimitError("maxInputBytes");
      let decoded: string;
      try {
        decoded = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
          carrier.bytes(index)
        );
      } catch {
        throw new XmlQueryError("filters and filenames require valid UTF-8", 2);
      }
      if (decoded !== carrier.args[index])
        throw new XmlQueryError("filters and filenames require lossless UTF-8", 2);
      await budget.tick(decoded.length);
    }
    const options = xqOptions(carrier.args);
    if (options.information) {
      const text = options.information === "version" ? "xq 3.4.3\n" : `usage: xq [options] <jq filter> [input file...]

xq: XML processor using jq filters. Read XML from files or standard input
and write the selected values as JSON.

  -h, --help                  Show this help
      --version               Show the xq frontend compatibility version
  -r, --raw-output            Write strings without JSON quotes
  -c, --compact-output        Write compact JSON
  -s, --slurp                 Collect input documents into an array
      --xml-force-list NAME   Always use arrays for NAME (repeatable)
      --xml-item-depth N      Emit items at depth N (0: whole document)
  -x, --xml-output            Write the filtered result as XML
      --xml-root NAME         Wrap XML output in a named element
  -i, --in-place              Update input files atomically (requires -x)

Attributes become @name; text alongside child elements becomes #text.
Example: xq -r '.root.name' document.xml
`;
      const bytes = new TextEncoder().encode(text);
      if (bytes.length > limits.maxOutputBytes) throw new XmlQueryLimitError("maxOutputBytes");
      executionStarted = true;
      await writeBytes(context.stdout, bytes, context.signal);
      return { exitCode: 0 };
    }

    const jqLimits = resolveJqLimits({
      maxOutputBytes: limits.maxOutputBytes,
      maxSourceBytes: limits.maxSourceBytes,
      maxDepth: limits.maxDepth * 2 + 2,
      maxSteps: limits.maxSteps,
      maxResults: limits.maxResults
    });
    function conversionError(error: unknown): never {
      context.signal.throwIfAborted();
      if (error instanceof XmlQueryError) conversionFailure = error;
      else if (error instanceof XmlLimitError) conversionFailure = new XmlQueryError(error.message, 5);
      else if (error instanceof SyntaxError) conversionFailure = new XmlQueryError(error.message, 1);
      else throw error;
      throw conversionFailure;
    }
    // Only XML conversion errors are reported here; jq owns its sink failures.
    executionStarted = true;
    const query = (context: CommandContext) => executeJq(context, jqLimits, async (bytes) => {
      try {
        if (active) await active.close();
        const source = readXmlChunks({ ...context, stdin: bytes }, undefined, budget, runtime);
        if (options.itemDepth > 0) {
          const items = StoredXmlDocument.parseItems(source, context, budget, options.itemDepth);
          activeItems = items;
          // Read the first item here so jq can still identify unreadable file operands.
          let item = await items.next();
          return (async function* () {
            try {
              while (!item.done) {
                yield* storedXmlToJson(item.value.document, budget, options.forceList, item.value.reference);
                item = await items.next();
              }
            } catch (error) { conversionError(error); }
            finally {
              await items.return(undefined as never);
              if (activeItems === items) activeItems = undefined;
            }
          })();
        }
        const document = await StoredXmlDocument.parse(source, context, budget);
        active = document;
        return (async function* () {
          let converted = false;
          try { yield* storedXmlToJson(document, budget, options.forceList); converted = true; }
          catch (error) { conversionError(error); }
          finally {
            try { await document.close().catch(error => { if (converted) throw error; }); }
            finally { if (active === document) active = undefined; }
          }
        })();
      } catch (error) { return conversionError(error); }
    });
    let result: { exitCode: number };
    if (options.inPlace) {
      const files = new Set(options.files);
      const args = options.jq.filter((_, index) => !files.has(index));
      result = { exitCode: 0 };
      for (const index of options.files) {
        const file = options.jq[index]!;
        const argumentValues = createCommandArguments([...args, file]);
        const current = { ...context, args: argumentValues.args, argumentValues };
        result = await xmlOutput(current, budget, options.root, file, query);
        if (result.exitCode !== 0) break;
      }
    } else {
      const argumentValues = createCommandArguments(options.jq);
      const current = { ...context, args: argumentValues.args, argumentValues };
      result = options.xml ? await xmlOutput(current, budget, options.root, undefined, query) : await query(current);
    }
    completed = true;
    return result;
  } catch (error) {
    context.signal.throwIfAborted();
    if (!(error instanceof XmlQueryError) || executionStarted && error !== conversionFailure) throw error;
    await writeDiagnostic(
      context.stderr,
      `${context.command}: ${error.message.slice(0, 1000)}\n`,
      context.signal
    );
    return { exitCode: error.status };
  } finally {
    try { if (activeItems) await activeItems.return(undefined as never).catch(error => { if (completed) throw error; }); }
    finally { if (active) await active.close().catch(error => { if (completed) throw error; }); }
  }
}
import type { VirtualShellPlugin } from "safe-bash-contracts";
export type { XmlCommandsOptions as XqCommandsOptions, XmlQueryLimits as XqLimits } from "safe-bash-xml-engine/limits";
export function createXqCommand(options: XmlCommandsOptions = {}): CommandDefinition { const configuredLimits = options.limits; const limits = resolveXmlQueryLimits(configuredLimits); const definition: CommandDefinition = { name: "xq", execute: context => executeXq(context, limits) }; if (configuredLimits === undefined) builtInDirectContextExecutors.add(definition.execute); return definition; }
export function createXqCommands(options: XmlCommandsOptions = {}): readonly CommandDefinition[] { return [createXqCommand(options)]; }
export function xqCommands(options: XmlCommandsOptions = {}): VirtualShellPlugin { const commands = createXqCommands(options); return { name: "xq-commands", setup(host) { if (!options.replace) for (const command of commands) if (host.commands.has(command.name)) throw new Error(`Command already registered: ${command.name}`); for (const command of commands) host.commands.register(command, {replace: options.replace ?? false}); } }; }

const syncXmlDecoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
function xmlElementToJsonSync(node: XmlElement): unknown {
  const result: Record<string, unknown> = Object.create(null);
  const names = new Set<string>();
  for (const attribute of node.attributes) {
    result["@" + attribute.name] = attribute.value;
  }
  const text: string[] = [];
  for (const child of node.content) {
    if (child.kind === "text" || child.kind === "cdata") text.push(child.text);
    else if (child.kind === "element") {
      const value = xmlElementToJsonSync(child);
      if (!names.has(child.name)) {
        result[child.name] = value;
        names.add(child.name);
      } else {
        const previous = result[child.name];
        if (Array.isArray(previous)) previous.push(value);
        else result[child.name] = [previous, value];
      }
    }
  }
  const value = text.join("").trim();
  if (Object.keys(result).length === 0) return value || null;
  if (value) result["#text"] = value;
  return result;
}

let lastXqXmlText: string | undefined;
let lastXqJsonStr: string | undefined;

export function evalSyncXq(
  inBytes: Uint8Array | undefined,
  opArgs: readonly string[],
  readFileSync?: (filePath: string) => Uint8Array | undefined,
): { jsonStr: string; jqArgs: string[] } | undefined {
  if ((inBytes && inBytes.byteLength > 8192) || opArgs.length > 12) return undefined;
  let rawOut = false;
  let compactOut = false;
  let nullInput = false;
  let ended = false;
  const extraJqArgs: string[] = [];
  const positional: string[] = [];
  for (let i = 0; i < opArgs.length; i++) {
    const a = opArgs[i]!;
    if (!ended && a === "--") { ended = true; continue; }
    if (!ended && a.startsWith("-") && a !== "-") {
      if (a === "--raw-output") { rawOut = true; continue; }
      if (a === "--compact-output") { compactOut = true; continue; }
      if (a === "--null-input") { nullInput = true; continue; }
      if (a === "--sort-keys") { extraJqArgs.push("-S"); continue; }
      if (a === "--join-output") { extraJqArgs.push("-j"); continue; }
      if (a === "--tab") { extraJqArgs.push("--tab"); continue; }
      if (a === "--indent") {
        if (i + 1 >= opArgs.length) return undefined;
        extraJqArgs.push("--indent", opArgs[++i]!);
        continue;
      }
      if (a === "--arg" || a === "--argjson") {
        if (i + 2 >= opArgs.length) return undefined;
        extraJqArgs.push(a, opArgs[i + 1]!, opArgs[i + 2]!);
        i += 2;
        continue;
      }
      if (!a.startsWith("--")) {
        let ok = true;
        for (let j = 1; j < a.length; j++) {
          const ch = a[j]!;
          if (ch === "r") rawOut = true;
          else if (ch === "c") compactOut = true;
          else if (ch === "n") nullInput = true;
          else if (ch === "S") extraJqArgs.push("-S");
          else if (ch === "j") extraJqArgs.push("-j");
          else { ok = false; break; }
        }
        if (ok) continue;
      }
      return undefined;
    }
    positional.push(a);
  }
  const filter = positional[0] ?? ".";
  const fileArg = positional[1];
  if (positional.length > 2) return undefined;
  if (nullInput && (fileArg !== undefined || /\binputs?\b/u.test(filter))) return undefined;
  let srcBytes = inBytes;
  if (fileArg !== undefined && fileArg !== "-") {
    if (!readFileSync) return undefined;
    const fBytes = readFileSync(fileArg);
    if (!fBytes || fBytes.byteLength > 8192) return undefined;
    srcBytes = fBytes;
  } else if (!nullInput && !srcBytes) {
    return undefined;
  }
  srcBytes ??= new Uint8Array(0);
  if (srcBytes.includes(0)) return undefined;
  let xmlText: string;
  try {
    xmlText = syncXmlDecoder.decode(srcBytes);
  } catch {
    return undefined;
  }
  let jsonStr: string;
  if (xmlText === lastXqXmlText && lastXqJsonStr !== undefined) {
    jsonStr = lastXqJsonStr;
  } else {
    let root: XmlElement;
    try {
      const limits = resolveXmlQueryLimits(undefined);
      const parser = parseXmlSteps(xmlText, { ...limits, maxContentNodes: limits.maxNodes, expectedEncoding: "UTF-8" });
      let step = parser.next();
      while (!step.done) step = parser.next();
      root = step.value;
    } catch {
      return undefined;
    }
    const rootObj: Record<string, unknown> = Object.create(null);
    rootObj[root.name] = xmlElementToJsonSync(root);
    jsonStr = JSON.stringify(rootObj);
    lastXqXmlText = xmlText;
    lastXqJsonStr = jsonStr;
  }
  const jqArgs: string[] = [];
  if (rawOut && compactOut) jqArgs.push("-rc");
  else if (rawOut) jqArgs.push("-r");
  else if (compactOut) jqArgs.push("-c");
  if (nullInput) jqArgs.push("-n");
  jqArgs.push(...extraJqArgs, filter);
  return { jsonStr: nullInput ? "null" : jsonStr, jqArgs };
}

import { syncCommandEvaluators } from "safe-bash-contracts/runtime-control";
syncCommandEvaluators.evalSyncXq = evalSyncXq;
