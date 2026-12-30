import { utf8ByteLength } from "safe-bash-query-engine/bytes";
import { escapeText } from "safe-bash-contracts/escaping";
import { decodeFormat, encodeFormat } from "./formats.js";
import { commandRuntimeIdentity, FsError, type CommandContext, type CommandDefinition, type VirtualShellPlugin } from "safe-bash-contracts";
import { mikeCommandMode, mikeFormat, mikeFilenameFormat, mikeHelp, mikeUsage, mikeEvalHelp, mikeAllHelp, parseMikeArguments } from "./arguments.js";
import { compileExpression } from "./expression.js";
import { Evaluator } from "./evaluate.js";
import { decodeDocuments, dereference, loadYaml, nodeTag, root, type Candidate, type NativeDocument, type YamlModule } from "./nodes.js";
import { readFuseFileStream, statFusePath, mkdirFusePath } from "safe-bash-contracts/filesystem";
import { encodeNative } from "./native-encoder.js";
import { MikeError, NativeWork } from "./native-work.js";
import { limitsFor, type MikeLimits } from "./native-limits.js";
import { captureInPlace, publishInPlace, InPlaceOutput, type InPlaceTarget } from "./inplace.js";

async function encodeNodeInfo(candidate: Candidate, yaml: YamlModule, work: NativeWork): Promise<string> {
  const node = candidate.node;
  const kind = yaml.isMap(node) ? "MappingNode" : yaml.isSeq(node) ? "SequenceNode" : yaml.isAlias(node) ? "AliasNode" : "ScalarNode";
  const styles: Readonly<Record<string, string>> = { QUOTE_DOUBLE: "DoubleQuotedStyle", QUOTE_SINGLE: "SingleQuotedStyle", BLOCK_LITERAL: "LiteralStyle", BLOCK_FOLDED: "FoldedStyle" };
  const style = yaml.isScalar(node) ? styles[node.type ?? ""] ?? "" : !yaml.isAlias(node) && node.flow ? "FlowStyle" : "";
  const location = candidate.isDerived ? undefined : work.positions.get(node);
  const info = {
    kind, style, anchor: "anchor" in node ? node.anchor ?? "" : "", tag: nodeTag(node, yaml),
    value: yaml.isScalar(node) ? String(node.value ?? "") : yaml.isAlias(node) ? node.source : "",
    line: location?.line ?? 0, column: location?.column ?? 0,
  };
  { const t = work.tick(); if (t) await t; }
  work.node(17);
  return yaml.stringify(info, { singleQuote: true }) + "\n";
}

async function writeVerbose(message: string, work: NativeWork): Promise<void> {
  const text = `time=${new Date().toISOString()} level=DEBUG source=safe-bash/yq msg=${JSON.stringify(message)}\n`;
  work.output(utf8ByteLength(text));
  await work.write(text, true);
}

export interface MikeYqOptions {
  readonly limits?: Partial<MikeLimits>;
  readonly replace?: boolean;
}

function pathOf(context: CommandContext, name: string): string {
  if (name.includes("\0")) throw new MikeError("path contains NUL");
  return name.startsWith("/") ? name : `${context.cwd.endsWith("/") ? context.cwd : `${context.cwd}/`}${name}`;
}

function inputError(error: unknown, filename: string, work: NativeWork): never {
  work.assertOpen();
  if (error instanceof FsError) {
    const description = { ENOENT: "no such file or directory", EACCES: "permission denied", ENOTDIR: "not a directory", EISDIR: "is a directory", ELOOP: "too many levels of symbolic links", EIO: "input/output error" }[error.code as string];
    if (description) throw new MikeError(`${error.code === "EISDIR" ? "read" : "open"} ${filename}: ${description}`);
  }
  throw error;
}

async function runCommand(context: CommandContext, limits: MikeLimits, work: NativeWork): Promise<{ exitCode: number }> {
  const commandMode = mikeCommandMode(context.args);
  try {
    const options = parseMikeArguments(context);
    work.capturePositions = options.verbose || options.debugNodeInfo;
    if (options.help || options.version) {
      const text = options.help ? commandMode === "eval-all" ? mikeAllHelp : commandMode === "eval" ? mikeEvalHelp : mikeHelp : "yq (safe-bash; bounded Mike Farah v4.53.3 profile)\n";
      work.output(utf8ByteLength(text));
      await work.write(text);
      return { exitCode: 0 };
    }
    const readText = async (filename: string): Promise<string> => {
      const path = pathOf(context, filename);
      const bytes = await work.readFile(path);
      work.assertOpen();
      try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); }
      catch { throw new MikeError(`bad file '${filename}': invalid UTF-8`); }
    };
    let expression = options.fromFile !== undefined ? await readText(options.fromFile) : options.expression;
    const splitExpression = options.splitFile !== undefined ? await readText(options.splitFile) : options.splitExpression;
    if (options.inplace && splitExpression !== undefined) throw new MikeError("write in place cannot be used with split file");
    const operands = [...options.operands];
    if (expression === undefined && operands.length && operands[0] !== "-") {
      let exists = false;
      if (!options.nullInput && !options.inplace && operands.length === 1) {
        try { exists = (await work.track(statFusePath(context.fs, pathOf(context, operands[0]!), { signal: work.signal }))).type !== "directory"; }
        catch (error) { work.assertOpen(); if (!(error instanceof FsError)) throw error; }
      }
      if (!exists) expression = operands.shift();
    }
    expression ??= ".";
    if (options.inplace && (!operands.length || operands[0] === "-")) throw new MikeError("write in place flag only applicable when giving an expression and at least one file");
    if (options.nullInput && operands.length) throw new MikeError("cannot pass files in when using null-input flag");
    const inputOption = mikeFormat(options.input);
    const outputOption = mikeFormat(options.output);
    const inferred = inputOption === "auto" ? mikeFilenameFormat(operands[0] ?? "") : "yaml";
    const format = inputOption === "auto" ? inferred : inputOption;
    const output = outputOption === "auto" ? inputOption === "auto" ? inferred : "yaml" : outputOption;
    const expressionOptions = { ...options, maxExpressionBytes: limits.maxExpressionBytes, maxExpressionDepth: limits.maxExpressionDepth };
    // Native pretty printing preserves strings that YAML 1.1 treats as booleans.
    if (options.prettyPrint) expression += ' | (... | (select(tag != "!!str"), select(tag == "!!str") | select(test("^([yY]|[yY][eE][sS]|[nN]|[nN][oO]|[oO][nN]|[oO][fF][fF])$") | not))) style = ""';
    const program = compileExpression(expression, expressionOptions);
    if (options.verbose) await writeVerbose(`Compiled expression ${expression}; input=${format}; output=${output}`, work);
    const splitProgram = splitExpression !== undefined ? compileExpression(splitExpression, expressionOptions) : undefined;
    const yaml = await work.track(loadYaml());
    work.assertOpen();
    const evaluator = new Evaluator(yaml, work, options.mergeSpec, options.indent, options.compactSequence, options);
    let results: InPlaceOutput | undefined;
    let qualified = false;
    let splitIndex = 0;
    const frontMatterBodies = new Map<number, string>();
    let frontMatterOpeningCRLF = false;
    const fallback = { fileIndex: 0, documentIndex: 0 };
    let previous: { fileIndex: number; documentIndex: number } | undefined;
    let original: InPlaceTarget | undefined;
    if (options.inplace) { original = await captureInPlace(pathOf(context, operands[0]!), work); }
    const print = async (candidates: Candidate[]) => {
      let pending = "";
      // Preserve per-write diagnostics and finite work-limit failure points.
      const batch = candidates.length > 1 && !options.verbose && limits.maxSteps === Infinity;
      const flush = async () => {
        const text = pending;
        pending = "";
        await work.write(new TextEncoder().encode(text));
      };
      try {
        for (const candidate of candidates) {
          { const t = work.tick(); if (t) await t; }
          const outputOrigin = candidate.outputOrigin;
          const origin = outputOrigin ?? candidate.document;
          const separator = !splitProgram && previous && (previous.fileIndex !== origin.fileIndex || previous.documentIndex !== origin.documentIndex) && output === "yaml" && !options.noDoc ? "---\n" : "";
          const outputCandidate = options.debugNodeInfo || output === "yaml" ? candidate
            : output === "json" ? { ...candidate, node: await evaluator.explode(candidate) }
            : dereference(candidate, yaml, work);
          let encoded = options.debugNodeInfo ? await encodeNodeInfo(candidate, yaml, work) : output !== "yaml" && output !== "json" ? await encodeFormat(outputCandidate, output, yaml, work, options.indent, options) : await encodeNative(outputCandidate, { format: output, indent: options.indent, unwrap: options.unwrap ?? output === "yaml", compactSequence: options.compactSequence, preserveDocumentStart: options.headerPreprocess && !options.noDoc && !separator }, yaml, work);
          if (options.verbose) await writeVerbose(`Selected node from ${candidate.document.filename || "stdin"}, document ${candidate.document.documentIndex}: ${await encodeNodeInfo(candidate, yaml, work)}`, work);
          if (options.nulOutput) {
            if (encoded.endsWith("\r\n")) encoded = encoded.slice(0, -2);
            else if (encoded.endsWith("\n") || encoded.endsWith("\r")) encoded = encoded.slice(0, -1);
            if (encoded.includes("\0")) throw new MikeError("can't serialise value because it contains NUL char and you are using NUL separated output");
            encoded += "\0";
          }
          let text = separator + encoded;
          if (candidate.document.fileIndex === 0 && frontMatterOpeningCRLF && text.startsWith("---\n")) text = `---\r\n${text.slice(4)}`;
          const frontMatterBody = frontMatterBodies.get(candidate.document.fileIndex);
          if (frontMatterBody !== undefined && options.frontMatter === "process") text += frontMatterBody;
          work.output(utf8ByteLength(text));
          if (splitProgram) {
            const [index] = await evaluator.run({kind: "literal", value: BigInt(splitIndex++)}, []);
            const names = await evaluator.run(splitProgram, [candidate], false, 0, false, new Map([["index", [{ ...index!, copiedChildren: true }]]]));
            const first = names[0] && dereference(names[0], yaml, work);
            const name = first && work.emptyMapLiterals.has(first.node) ? "{}" : first && yaml.isScalar(first.node) ? first.node.source ?? String(first.node.value) : "";
            const path = pathOf(context, `${name}.${output === "yaml" ? "yml" : output}`);
            const parent = path.slice(0, path.lastIndexOf("/")) || "/";
            await work.track(mkdirFusePath(context.fs, parent, { recursive: true, signal: work.signal }));
            work.assertOpen();
            await work.writeFile(path, text);
            work.assertOpen();
          } else if (options.inplace) await (results ??= new InPlaceOutput(work)).append(text);
          else if (batch) {
            if (pending && pending.length + text.length > 4096) await flush();
            if (text.length >= 4096) await work.write(text);
            else if (text.length) {
              pending += text;
              // Keep the per-candidate encoding checkpoint; flushing must not charge it again.
              const checkpoint = work.tick();
              if (checkpoint) await checkpoint;
            }
          } else await work.write(text);
          const tag = nodeTag(outputCandidate.node, yaml);
          qualified ||= tag !== "!!null" && !(tag === "!!bool" && yaml.isScalar(outputCandidate.node)
            && String(outputCandidate.node.source ?? outputCandidate.node.value) === "false");
          if (outputOrigin !== undefined && outputOrigin !== null) previous = outputOrigin;
          else {
            fallback.fileIndex = origin.fileIndex;
            fallback.documentIndex = origin.documentIndex;
            previous = fallback;
          }
        }
      } finally {
        if (pending && !work.signal.aborted) await flush();
      }
    };
    const all: Candidate[] = [];
    if (options.nullInput) {
      const doc = new yaml.Document<import("yaml").Node>();
      const node = new yaml.Scalar(null);
      work.node();
      node.source = "";
      doc.contents = node;
      await print(await evaluator.run(program, [root({ doc, filename: "", fileIndex: 0, documentIndex: 0, format: "yaml" })]));
    } else {
      let hasDocument = false;
      for (const [fileIndex, filename] of (operands.length ? operands : ["-"]).entries()) {
        const accept = async (document: NativeDocument) => {
          // Native eval-all preprocesses headers only for the first operand;
          // later whitespace/comment-only YAML contributes no document.
          if (options.all && options.headerPreprocess && fileIndex > 0 && document.implicit) return;
          hasDocument = true;
          const node = document.doc.contents;
          if (options.headerPreprocess && document.documentIndex === 0 && yaml.isScalar(node) && node.commentBefore) {
            // A preprocessed scalar header belongs to the document, including
            // when unwrapping bypasses the YAML serializer or embeds the value.
            work.documentContentComments.set(document.doc, node.commentBefore);
            node.commentBefore = null;
          }
          if (options.verbose) await writeVerbose(`Parsed ${filename}, document ${document.documentIndex}`, work);
          if (options.all) { if (all.length >= limits.maxDocuments) throw new MikeError("yq limit exceeded: maxDocuments"); all.push({...root(document), evaluateTogether: true}); }
          else await print(await evaluator.run(program, [root(document)]));
        };
        if (format === "json" && !(options.frontMatter !== undefined && fileIndex === 0)) {
          const path = pathOf(context, filename);
          const source = work.decode(async function* () {
            if (filename === "-") { yield* context.stdin; return; }
            try { yield* (fileIndex === 0 && original ? original.source : readFuseFileStream(context.fs, path, { signal: work.signal, maxBytes: work.remainingInputBytes })); }
            catch (error) { inputError(error, filename, work); }
          }, filename);
          await decodeDocuments(source, filename, fileIndex, "json", yaml, work, accept);
          continue;
        }
        let bytes: Uint8Array;
        if (filename === "-") bytes = await work.collect(() => context.stdin);
        else {
          const path = pathOf(context, filename);
          try {
            bytes = fileIndex === 0 && original ? await work.collect(() => original.source) : await work.readFile(path);
          } catch (error) {
            inputError(error, filename, work);
          }
        }
        work.assertOpen();
        // Zero-byte YAML operands contribute no documents; fallback is invocation-wide.
        if (!bytes.length && (format === "yaml" || format === "kyaml")) continue;
        let text: string;
        try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); }
        catch { throw new MikeError(`bad file '${filename}': invalid UTF-8`); }
        if (options.frontMatter !== undefined && fileIndex === 0) {
          frontMatterOpeningCRLF = text.startsWith("---\r\n");
          const firstEnd = text.indexOf("\n");
          let end = firstEnd >= 0 && text.slice(0, firstEnd).trimEnd() === "---" ? firstEnd + 1 : 0;
          while (end < text.length) {
            { const t = work.tick(); if (t) await t; }
            const newline = text.indexOf("\n", end);
            const lineEnd = newline < 0 ? text.length : newline;
            const line = text.slice(end, lineEnd).trimEnd();
            if (/^(?:---|\.\.\.)(?:[ \t]+#.*)?$/u.test(line)) {
              // The closing line belongs to the untouched body, not the YAML expression input.
              frontMatterBodies.set(fileIndex, text.slice(end));
              text = text.slice(0, end);
              break;
            }
            end = newline < 0 ? text.length : newline + 1;
          }
        }
        await decodeFormat(text, filename, fileIndex, options.frontMatter !== undefined && fileIndex === 0 ? "yaml" : format, yaml, work, accept, options);
      }
      if (!hasDocument && (format === "json" || format === "yaml" || format === "kyaml")) {
        work.document();
        work.node();
        const node = new yaml.Scalar(null);
        node.source = "";
        const doc = new yaml.Document<import("yaml").Node>();
        doc.contents = node;
        const candidate = root({doc, filename: "", fileIndex: 0, documentIndex: 0, format: format === "json" ? "json" : "yaml"});
        if (options.all) all.push(candidate);
        else await print(await evaluator.run(program, [candidate]));
      }
      if (options.all) await print(await evaluator.run(program, all));
    }
    if (options.exitStatus && !qualified) throw new MikeError("no matches found");
    if (options.inplace) await publishInPlace(original!, results?.bytes() ?? new Uint8Array(), work);
    return { exitCode: 0 };
  } catch (error) {
    context.signal.throwIfAborted();
    work.assertOpen();
    if (error instanceof MikeError) {
      const selected = commandMode === "eval-all" ? mikeAllHelp : commandMode === "eval" ? mikeEvalHelp : undefined;
      const usage = selected ? selected.slice(selected.indexOf("Usage:")) + "\n" : mikeUsage;
      const message = escapeText(`Error: ${error.message}\n${error.usage ? usage : ""}`, "diagnostic");
      await work.write(message, true);
      return { exitCode: 1 };
    }
    if (error instanceof FsError) {
      const message = escapeText(error.code === "EFBIG" && error.syscall === "readFile" ? "yq limit exceeded: maxInputBytes" : error.message, "diagnostic");
      await work.write(utf8ByteLength(message) < 65520 ? `Error: ${message}\n` : "Error: yq diagnostic exceeds safety limit\n", true);
      return { exitCode: 1 };
    }
    throw error;
  }
}

async function execute(context: CommandContext, limits: MikeLimits): Promise<{ exitCode: number }> {
  const work = new NativeWork(context, limits);
  let result: { exitCode: number } | undefined;
  let primary: unknown;
  let failed = false;
  try { result = await runCommand(context, limits, work); }
  catch (error) { failed = true; primary = error; }
  try { await work.close(); }
  catch (error) { if (!failed) { failed = true; primary = error; } }
  context.signal.throwIfAborted();
  if (failed) throw primary;
  return result!;
}

export function createMikeYqCommand(options: MikeYqOptions = {}): CommandDefinition {
  if (!options || typeof options !== "object" || Array.isArray(options) || Object.keys(options).some(key => key !== "limits" && key !== "replace") || options.replace !== undefined && typeof options.replace !== "boolean") throw new TypeError("invalid yq options");
  const limits = limitsFor(options.limits);
  return Object.freeze({ name: "yq", runtimeIdentity: commandRuntimeIdentity, async execute(context: CommandContext) { return execute(context, limits); } });
}

export function createMikeYqCommands(options: MikeYqOptions = {}): readonly CommandDefinition[] {
  return Object.freeze([createMikeYqCommand(options)]);
}

export function mikeYqCommands(options: MikeYqOptions = {}): VirtualShellPlugin {
  const definitions = createMikeYqCommands(options);
  const replace = options.replace ?? false;
  return Object.freeze({ name: "mike-yq-commands", setup(host) {
    for (const definition of definitions) host.commands.register(definition, { replace });
  } } satisfies VirtualShellPlugin);
}
