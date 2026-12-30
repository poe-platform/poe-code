import { accessFusePath, type FuseFileSystem, type FuseStat } from "@poe-code/safe-fs/runtime-core";
import { compareUtf8, equalBytes } from "../byte-encoding.js";
import { shellValueByteLength, shellValueBytes, shellValueText, type ShellValue } from "../contracts/value.js";
import { yieldTurn } from "../contracts/yield.js";
import type { CommandContext } from "../contracts/index.js";
import { isFsError } from "../contracts/index.js";
import { streamPath } from "../commands/stream-input.js";
import type { Word } from "./parser.js";
import { descriptorPath } from "./descriptor-filesystem.js";
import { matchesPattern, patternText } from "./pattern.js";
import { cCollation, utf8Locale } from "./locale.js";
import type { StringWork } from "./string-operations.js";
import { filePredicateMetadata, evaluateFilePredicate, type PredicateIdentity, type FilePredicateMetadataScope } from "../commands/file-predicates.js";

export type ConditionalExpression =
  | { kind: "nonempty"; operand: Word }
  | { kind: "unary"; operator: string; operand: Word }
  | { kind: "binary"; operator: string; left: Word; right: Word }
  | { kind: "not"; operand: ConditionalExpression }
  | { kind: "and"; left: ConditionalExpression; right: ConditionalExpression }
  | { kind: "or"; left: ConditionalExpression; right: ConditionalExpression };

export const conditionalUnary = new Set(["-n", "-z", "-e", "-a", "-f", "-d", "-s", "-L", "-h", "-r", "-w", "-x", "-v", "-o", "-b", "-c", "-p", "-S", "-t", "-O", "-G", "-R", "-N", "-u", "-g", "-k"]);
export const conditionalBinary = new Set(["=", "==", "!=", "<", ">", "=~", "-eq", "-ne", "-lt", "-le", "-gt", "-ge", "-nt", "-ot", "-ef"]);

// Literal strings and absolute file operands do not depend on cwd. Other
// operands may evaluate substitutions, array indices or prompt transformations.
export function isCwdIndependentConditional(expression: ConditionalExpression, checkedCwd: boolean): boolean {
  const pending = [expression];
  while (pending.length) {
    const node = pending.pop()!;
    if (node.kind === "not") pending.push(node.operand);
    else if (node.kind === "and" || node.kind === "or") pending.push(node.left, node.right);
    else if (node.kind === "binary") {
      if (!node.left.parts.every(part => part.kind === "text")
        || !node.right.parts.every(part => part.kind === "text")) return false;
      if (!["=", "==", "!=", "<", ">", "=~"].includes(node.operator)) {
        if (!checkedCwd || !["-nt", "-ot", "-ef"].includes(node.operator)
          || node.left.parts[0]?.kind !== "text" || !node.left.parts[0].value.startsWith("/")
          || node.right.parts[0]?.kind !== "text" || !node.right.parts[0].value.startsWith("/")) return false;
      }
    } else {
      if (!node.operand.parts.every(part => part.kind === "text")) return false;
      if (node.kind === "unary" && node.operator !== "-n" && node.operator !== "-z") {
        if (!checkedCwd || !["-e", "-a", "-f", "-d", "-s", "-L", "-h", "-r", "-w", "-x", "-b", "-c", "-p", "-S", "-O", "-G", "-N", "-u", "-g", "-k"].includes(node.operator)
          || node.operand.parts[0]?.kind !== "text" || !node.operand.parts[0].value.startsWith("/")) return false;
      }
    }
  }
  return true;
}

export class ConditionalUnsupported extends Error {}

export interface ConditionalCollationCache {
  current?: { locale: string; collator: Intl.Collator };
}

interface ConditionalContext {
  readonly fs: FuseFileSystem;
  readonly shellPredicates?: Pick<NonNullable<CommandContext["shellPredicates"]>, "descriptorStat" | "sameFile">;
  readonly descriptorExists?: (descriptor: number) => boolean;
  readonly cwd: string;
  readonly statCwdChild?: (name: Uint8Array) => Promise<FuseStat>;
  readonly signal: AbortSignal;
  readonly locale: string;
  readonly characterLocale?: string;
  readonly work: StringWork;
  readonly ignoreCase?: boolean;
  readonly extglob?: boolean;
  readonly predicateIdentity?: PredicateIdentity | undefined;
  expand(word: Word, pattern?: boolean): Promise<ShellValue>;
  arithmetic(value: string): bigint | undefined | Promise<bigint | undefined>;
  regex?(subject: string, pattern: Word, negated: boolean): Promise<number>;
  present(name: string, operand: Word): Promise<boolean>;
  option(name: string): boolean;
  reference(name: string): boolean;
  trace?(expression: string): Promise<void>;
}

function unsupported(detail: string): never { throw new ConditionalUnsupported(`[[ ${detail}: unsupported conditional profile`); }

function charge(context: ConditionalContext, amount = 1): void | Promise<void> {
  context.signal.throwIfAborted();
  if (amount > context.work.remaining) context.work.exhausted();
  const previous = context.work.remaining;
  context.work.remaining -= amount;
  if ((previous >>> 10) !== (context.work.remaining >>> 10)) {
    return yieldTurn().then(() => context.signal.throwIfAborted());
  }
}

interface ConditionalMetadata extends FilePredicateMetadataScope {
  current?: { path: ShellValue; link: boolean; revision: object; stat: FuseStat | undefined };
}

async function unary(operator: string, path: ShellValue, operand: Word, context: ConditionalContext, files: ConditionalMetadata): Promise<boolean> {
  const value = shellValueText(path);
  if (operator === "-n") return value.length > 0;
  if (operator === "-z") return value.length === 0;
  if (operator === "-v") return context.present(value, operand);
  if (operator === "-o") return context.option(value);
  if (operator === "-R") return context.reference(value);
  // Virtual shell descriptors do not expose terminal capabilities.
  if (operator === "-t") return false;
  if (["-b", "-p", "-S", "-u", "-g", "-k", "-O", "-G", "-N"].includes(operator)) {
    try { return await evaluateFilePredicate(context, operator, path, undefined, context.predicateIdentity); }
    catch (error) {
      context.signal.throwIfAborted();
      if (isFsError(error) && ["ENOTSUP", "EOPNOTSUPP", "ENOSYS"].includes(error.code)) unsupported(error.message);
      throw error;
    }
  }
  if (!["-e", "-a", "-f", "-d", "-c", "-s", "-L", "-h", "-r", "-w", "-x"].includes(operator)) unsupported(operator);
  if (value === "") return false;
  if ((operator === "-e" || operator === "-a") && context.descriptorExists) {
    const descriptor = descriptorPath(value);
    if (descriptor !== undefined) return context.descriptorExists(descriptor);
  }
  const access = ["-r", "-w", "-x"].includes(operator);
  try {
    if (access) {
      await accessFusePath(context.fs, streamPath(context, path), operator === "-r" ? 4 : operator === "-w" ? 2 : 1, { signal: context.signal });
      context.signal.throwIfAborted(); return true;
    }
    const link = operator === "-L" || operator === "-h";
    // Descriptor bindings can change independently of filesystem metadata.
    const revision = value.startsWith("/dev/") ? undefined : context.fs.metadataRevision;
    const cached = files.current;
    const reuse = revision !== undefined && cached?.revision === revision && cached.link === link
      && (cached.path === path || equalBytes(shellValueBytes(cached.path), shellValueBytes(path)));
    const metadata = reuse ? cached.stat : await filePredicateMetadata(context, path, link, files);
    context.signal.throwIfAborted();
    if (!reuse && revision !== undefined && revision === context.fs.metadataRevision) {
      files.current = { path, link, revision, stat: metadata };
    }
    if (!metadata) return false;
    if (operator === "-f") return metadata.type === "file";
    if (operator === "-c") return metadata.type === "character";
    if (operator === "-d") return metadata.type === "directory";
    if (operator === "-s") return metadata.size > 0;
    if (operator === "-L" || operator === "-h") return metadata.type === "symlink";
    return true;
  } catch (error) {
    context.signal.throwIfAborted();
    if (!isFsError(error)) throw error;
    const errno = error.code;
    if (errno === "ENOENT" || errno === "ENOTDIR" || errno === "EACCES" || errno === "EPERM" || errno === "ELOOP") return false;
    if (access && errno === "EROFS") return false;
    if (errno === "ENOTSUP" || errno === "EOPNOTSUPP" || errno === "ENOSYS") unsupported("filesystem capability");
    throw error;
  }
}

async function leaf(node: Extract<ConditionalExpression, { kind: "nonempty" | "unary" | "binary" }>, context: ConditionalContext, negated: boolean, collation: ConditionalCollationCache, files: ConditionalMetadata): Promise<boolean | number> {
  const prefix = negated ? "! " : "";
  if (node.kind === "nonempty" || node.kind === "unary") {
    const expanded = await context.expand(node.operand);
    const value = shellValueText(expanded);
    const operator = node.kind === "unary" ? node.operator : "-n";
    await context.trace?.(`${prefix}${operator} ${value || "''"}`);
    return node.kind === "nonempty" ? value.length > 0 : unary(operator, expanded, node.operand, context, files);
  }
  const leftValue = await context.expand(node.left);
  const left = shellValueText(leftValue);
  if (node.operator === "=~" && context.regex) return context.regex(left, node.right, negated);
  const pattern = ["=", "==", "!="].includes(node.operator);
  const literal = pattern && !context.ignoreCase && node.right.parts.every(part => part.quoted);
  const rightValue = await context.expand(node.right, pattern && !literal);
  const right = shellValueText(rightValue);
  await context.trace?.(`${prefix}${left || "''"} ${node.operator} ${(literal ? right.replace(/./gsu, "\\$&") : right) || "''"}`);
  if (node.operator === "=~") unsupported(node.operator);
  if (["-nt", "-ot", "-ef"].includes(node.operator)) {
    try { return await evaluateFilePredicate(context, node.operator, leftValue, rightValue); }
    catch (error) {
      context.signal.throwIfAborted();
      if (isFsError(error) && ["ENOTSUP", "EOPNOTSUPP", "ENOSYS"].includes(error.code)) unsupported("filesystem capability");
      throw error;
    }
  }
  if (literal) {
    // Decoding invalid UTF-8 would collapse distinct quoted operands to U+FFFD.
    const checkpoint = charge(context, shellValueByteLength(leftValue) + shellValueByteLength(rightValue));
    if (checkpoint) await checkpoint;
    const match = typeof leftValue === "string" && typeof rightValue === "string"
      ? leftValue === rightValue
      : equalBytes(shellValueBytes(leftValue, context.work.allocation), shellValueBytes(rightValue, context.work.allocation));
    return node.operator === "!=" ? !match : match;
  }
  if (pattern) {
    let match: boolean;
    try {
      const byteMode = ["C", "POSIX"].includes(context.characterLocale ?? context.locale);
      match = await matchesPattern(await patternText(right, byteMode, context.work), await patternText(left, byteMode, context.work), context.work, context.ignoreCase, !!context.extglob,
        { collate: context.locale, ctype: context.characterLocale || context.locale });
    } catch (error) {
      if (error instanceof RangeError) unsupported("collation locale");
      throw error;
    }
    return node.operator === "!=" ? !match : match;
  }
  if (node.operator === "<" || node.operator === ">") {
    const checkpoint = charge(context, context.work.remaining === Infinity
      ? 1 : shellValueByteLength(left) + shellValueByteLength(right));
    if (checkpoint) await checkpoint;
    let order: number;
    if (cCollation(context.locale)) {
      order = compareUtf8(left, right);
    } else {
      if (!utf8Locale(context.locale)) unsupported("collation locale");
      const locale = context.locale.split(".")[0]!.split("_").join("-");
      try {
        let cached = collation.current;
        if (cached?.locale !== locale) {
          if (Intl.Collator.supportedLocalesOf([locale]).length === 0) unsupported("collation locale");
          cached = { locale, collator: new Intl.Collator(locale) };
          collation.current = cached;
        }
        order = cached.collator.compare(left, right);
      } catch { unsupported("collation locale"); }
    }
    return node.operator === "<" ? order < 0 : order > 0;
  }
  const checkpoint = charge(context, left.length + right.length);
  if (checkpoint) await checkpoint;
  const first = await context.arithmetic(left);
  if (first === undefined) return false;
  const second = await context.arithmetic(right);
  if (second === undefined) return false;
  switch (node.operator) {
    case "-eq": return first === second;
    case "-ne": return first !== second;
    case "-lt": return first < second;
    case "-le": return first <= second;
    case "-gt": return first > second;
    case "-ge": return first >= second;
    default: return unsupported(node.operator);
  }
}

export async function evaluateConditional(expression: ConditionalExpression, context: ConditionalContext, collation: ConditionalCollationCache = {}): Promise<number> {
  // One metadata result and one retained walk bound memory regardless of expression length.
  const files: ConditionalMetadata = {};
  const stack: { node: ConditionalExpression; stage: number }[] = [{ node: expression, stage: 0 }];
  let result = 1;
  let negated = false;
  try {
    while (stack.length) {
      const checkpoint = charge(context);
      if (checkpoint) await checkpoint;
      const frame = stack.at(-1)!, node = frame.node;
      if (node.kind === "not") {
        negated = !negated;
        if (frame.stage++ === 0) stack.push({ node: node.operand, stage: 0 });
        else { result = result === 0 ? 1 : 0; stack.pop(); }
      } else if (node.kind === "and" || node.kind === "or") {
        if (frame.stage === 0) { frame.stage = 1; stack.push({ node: node.left, stage: 0 }); }
        else if (frame.stage === 1 && (node.kind === "and" ? result === 0 : result !== 0)) { frame.stage = 2; stack.push({ node: node.right, stage: 0 }); }
        else stack.pop();
      } else { const value = await leaf(node, context, !!context.trace && negated, collation, files); result = typeof value === "number" ? value : Number(!value); stack.pop(); }
    }
    context.signal.throwIfAborted();
    return result;
  } finally { if (files.parent) await files.parent.entry.forget(); }
}
