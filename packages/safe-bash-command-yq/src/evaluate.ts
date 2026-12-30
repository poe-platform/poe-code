import { xmlDefaults, type XmlPreferences } from "./xml.js";
import { utf8ByteLength, utf8Encoder, compareBytes } from "safe-bash-query-engine/bytes";
import type { Node, Pair, YAMLMap, YAMLSeq } from "yaml";
import type { Expression } from "./expression.js";
import { cloneForExpansion, cloneNode, decodeDocuments, dereference, hexIntegerError, nodeTag, replace, scalar, truth, type Candidate, type YamlModule } from "./nodes.js";
import { customNumericTag, encodeNative, parseInteger, parseScalarFloat } from "./native-encoder.js";
import { MikeError, type NativeWork } from "./native-work.js";
import { readComment, assignComment, copyDocumentFootComment, detachMapFootComments } from "./comments.js";
import { isTimestamp } from "./timestamp.js";
import { timestampArithmetic } from "./timestamp-arithmetic.js";
import { decodeFormat, encodeFormat, type MikeFormat } from "./formats.js";
import { envsubst } from "./envsubst.js";
import { parseDateTime, formatDateTime, inTimezone, rfc3339 } from "./datetime.js";
import { Pattern } from "safe-bash-regex-engine";
import { Budget, ProgramError } from "safe-bash-regex-engine/text/budget";

function value(node: Node, yaml: YamlModule): string | number | bigint | boolean | null {
  if (!yaml.isScalar(node)) throw new MikeError("expected a scalar value");
  const result: unknown = node.value;
  if (result == null) return null;
  if (typeof result === "string" && node.tag && !node.tag.startsWith("tag:yaml.org,2002:")) {
    if (/^[+-]?[0-9]+$/u.test(result)) return BigInt(result);
    if (/^[+-]?0[xX][0-9a-fA-F]+$/u.test(result)) {
      if (result[0] === "+" || result[0] === "-") throw new MikeError(`strconv.ParseInt: parsing ${JSON.stringify(result)}: invalid syntax`);
      return BigInt(result);
    }
    if (/^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/u.test(result)) return Number(result);
  }
  if (typeof result === "string" && node.tag === "tag:yaml.org,2002:int") {
    return parseInteger(result);
  }
  if (typeof result === "string" && node.tag === "tag:yaml.org,2002:float") return Number(result);
  if (typeof result === "string" && node.tag === "tag:yaml.org,2002:bool") return result.toLowerCase() === "true";
  if (["string", "number", "bigint", "boolean"].includes(typeof result)) return result as string | number | bigint | boolean;
  throw new MikeError("unsupported scalar value");
}

function scalarText(node: Node, yaml: YamlModule): string {
  if (!yaml.isScalar(node)) throw new MikeError("expected a scalar value");
  return node.source ?? String(node.value);
}

export class Evaluator {
  #warnedMerge = false;
  #dateLayout: string | undefined;
  #splitDocument = 0;
  constructor(readonly yaml: YamlModule, readonly work: NativeWork, readonly mergeSpec = false, readonly indent = 2, readonly compactSequence = false, readonly xml: XmlPreferences = xmlDefaults) {}

  async substitute(text: string, pattern: Pattern, replacement: string): Promise<string> {
    const budget = new Budget({ ...this.work.context, signal: this.work.signal }, {
      maxSteps: this.work.limits.maxSteps,
    });
    try {
      const parts: string[] = [];
      let bytes = 0, copied = 0, cursor = 0, previousEnd = -1;
      const append = (part: string) => {
        budget.step(part.length + 1);
        bytes += utf8ByteLength(part);
        if (bytes > this.work.limits.maxScalarBytes) throw new MikeError("yq limit exceeded: maxScalarBytes");
        parts.push(part);
      };
      while (cursor <= text.length) {
        const match = await pattern.find(text, budget, cursor);
        if (!match) break;
        // Go ignores an empty match immediately following the previous match.
        if (match.start !== match.end || match.start !== previousEnd) {
          append(text.slice(copied, match.start));
          let literalStart = 0;
          for (let index = 0; index < replacement.length; index++) {
            budget.step();
            if (replacement[index] !== "$") continue;
            append(replacement.slice(literalStart, index));
            if (replacement[index + 1] === "$") { append("$"); index++; }
            else {
              const braced = replacement[index + 1] === "{";
              const start = index + (braced ? 2 : 1);
              let end = start;
              while (end < replacement.length) {
                const character = String.fromCodePoint(replacement.codePointAt(end)!);
                if (!/[\p{L}\p{Nd}_]/u.test(character)) break;
                budget.step(character.length);
                end += character.length;
              }
              if (end === start || braced && replacement[end] !== "}") append("$");
              else {
                const name = replacement.slice(start, end);
                // Go treats longer decimal keys as names, and duplicate names
                // expand to the first participating capture (including empty).
                let group = name.length <= 9 && /^(?:0|[1-9][0-9]*)$/u.test(name) ? Number(name) : undefined;
                if (group === undefined) for (const [captureIndex, captureName] of pattern.captureNames) {
                  budget.step(Math.min(captureName.length, name.length) + 1);
                  if (captureName === name && match.groups[captureIndex] != null) { group = captureIndex; break; }
                }
                append(group === undefined ? "" : match.groups[group] ?? "");
                index = braced ? end : end - 1;
              }
            }
            literalStart = index + 1;
          }
          append(replacement.slice(literalStart));
          copied = match.end;
        }
        previousEnd = match.end;
        cursor = match.end > match.start ? match.end : match.end + ((text.codePointAt(match.end) ?? 0) > 0xffff ? 2 : 1);
        await budget.checkpoint();
      }
      append(text.slice(copied));
      return parts.join("");
    } catch (error) {
      this.work.assertOpen();
      if (error instanceof ProgramError) throw new MikeError(error.message);
      throw error;
    } finally { const tick = this.work.tick(budget.stepsUsed); if (tick) await tick; }
  }

  async match(first: string, pattern: string): Promise<boolean> {
    { const t = this.work.tick(first.length + pattern.length); if (t) await t; }
    const name = utf8Encoder.encode(first);
    const glob = utf8Encoder.encode(pattern);
    let nameIndex = 0;
    let patternIndex = 0;
    let restartPattern = 0;
    let restartName = 0;
    while (patternIndex < glob.length || nameIndex < name.length) {
      { const t = this.work.tick(); if (t) await t; }
      if (patternIndex < glob.length) {
        const character = glob[patternIndex];
        if (character === 42) { restartPattern = patternIndex; restartName = nameIndex + 1; patternIndex++; continue; }
        if (nameIndex < name.length && (character === 63 || character === name[nameIndex])) { patternIndex++; nameIndex++; continue; }
      }
      if (restartName > 0 && restartName <= name.length) { patternIndex = restartPattern; nameIndex = restartName; continue; }
      return false;
    }
    return true;
  }

  child(node: Node, parent: Candidate, collection?: YAMLMap | YAMLSeq, slot?: number): Candidate {
    this.work.node();
    return { node, document: parent.document, isDerived: collection === undefined || parent.isDerived === true,
      ...(parent.outputOrigin ? { outputOrigin: parent.outputOrigin } : {}),
      ...(parent.copiedChildren ? { copiedChildren: true as const } : {}),
      ...(collection === undefined ? {} : { parent: collection, slot: slot! }),
      ...(collection === undefined ? parent.ancestry && parent.keyNode !== false ? { ancestry: parent.keyNode ? { ...parent.ancestry, key: parent.node } : parent.ancestry } : {} : {
        ancestry: { parent, key: this.yaml.isMap(collection) ? collection.items[slot!]!.key as Node : slot!,
          parsedKey: this.yaml.isMap(collection) || !parent.copiedChildren && this.work.sourceParents.get(node)?.parent === collection },
      }),
    };
  }

  async toEntries(input: Candidate): Promise<Candidate> {
    const yaml = this.yaml;
    const base = dereference(input, yaml, this.work);
    if (!yaml.isCollection(base.node)) throw new MikeError(`to_entries only supports maps and arrays, got ${nodeTag(base.node, yaml)}`);
    this.work.node();
    const result = new yaml.YAMLSeq();
    if (base.node.commentBefore !== undefined) result.commentBefore = base.node.commentBefore;
    if (base.node.comment !== undefined) result.comment = base.node.comment;
    for (let index = 0; index < base.node.items.length; index++) {
      { const t = this.work.tick(); if (t) await t; }
      const item = base.node.items[index]!;
      const key = yaml.isMap(base.node) ? (item as Pair).key as Node : scalar(yaml, this.work, BigInt(index));
      const member = yaml.isMap(base.node) ? (item as Pair).value as Node : item as Node;
      this.work.node();
      const entry = new yaml.YAMLMap();
      const copiedKey = await cloneNode(key, yaml, this.work);
      if (index === 0 && yaml.isMap(base.node) && copiedKey.commentBefore !== undefined) {
        result.commentBefore = copiedKey.commentBefore;
        delete copiedKey.commentBefore;
      }
      entry.items.push(new yaml.Pair(scalar(yaml, this.work, "key"), copiedKey));
      entry.items.push(new yaml.Pair(scalar(yaml, this.work, "value"), await cloneNode(member, yaml, this.work)));
      result.items.push(entry);
    }
    const candidate = this.child(result, input);
    // A replacement inherits its parent's origin, but a root replacement has none.
    if (!candidate.ancestry) {
      candidate.document = { ...input.document, filename: "", fileIndex: 0, documentIndex: 0 };
      candidate.outputOrigin = { fileIndex: 0, documentIndex: 0 };
    }
    return candidate;
  }

  async fromEntries(input: Candidate): Promise<YAMLMap> {
    const yaml = this.yaml;
    const base = dereference(input, yaml, this.work);
    if (!yaml.isSeq(base.node)) throw new MikeError("from_entries only supports arrays");
    this.work.node();
    const result = new yaml.YAMLMap();
    if (base.node.flow !== undefined) result.flow = base.node.flow;
    if (base.node.commentBefore !== undefined) result.commentBefore = base.node.commentBefore;
    if (base.node.comment !== undefined) result.comment = base.node.comment;
    for (const item of base.node.items) {
      { const t = this.work.tick(); if (t) await t; }
      if (!yaml.isNode(item)) throw new MikeError("from_entries expects key/value entries");
      const entry = dereference(this.child(item, base), yaml, this.work);
      const fields = await this.entries(entry);
      const key = fields.get("key");
      const member = fields.get("value");
      if (!key || !member) throw new MikeError("from_entries expects key/value entries");
      result.items.push(new yaml.Pair(await cloneNode(key.node, yaml, this.work), await cloneNode(member.node, yaml, this.work)));
    }
    return result;
  }

  async sort(input: Candidate, expression: Expression, depth: number, variables: ReadonlyMap<string, Candidate[]>): Promise<YAMLSeq | YAMLMap> {
    const yaml = this.yaml;
    const base = dereference(input, yaml, this.work);
    if (!yaml.isCollection(base.node)) throw new MikeError(`cannot sort ${nodeTag(base.node, yaml)}, can only sort arrays or maps`);
    const result = await cloneNode(base.node, yaml, this.work) as YAMLSeq | YAMLMap;
    const members: { item: Node | Pair; keys: { node: Node; bytes?: Uint8Array }[] }[] = [];
    for (const item of result.items) {
      { const t = this.work.tick(); if (t) await t; }
      const candidate = this.child(yaml.isMap(result) ? (item as Pair).value as Node : item as Node, base);
      const keys = await this.run(expression, [candidate], false, depth + 1, false, variables);
      this.work.node(keys.length);
      members.push({ item: item as Node | Pair, keys: keys.map(key => ({ node: dereference(key, yaml, this.work).node })) });
    }
    const compare = async (first: typeof members[number], second: typeof members[number]): Promise<number> => {
      for (let index = 0; index < Math.min(first.keys.length, second.keys.length); index++) {
        { const t = this.work.tick(); if (t) await t; }
        const leftKey = first.keys[index]!;
        const rightKey = second.keys[index]!;
        const leftNode = leftKey.node;
        const rightNode = rightKey.node;
        const left = yaml.isScalar(leftNode) ? value(leftNode, yaml) : "";
        const right = yaml.isScalar(rightNode) ? value(rightNode, yaml) : "";
        if (left === null && right === null) continue;
        if (left === null) return -1;
        if (right === null) return 1;
        if (typeof left === "boolean" && typeof right !== "boolean") return -1;
        if (typeof left !== "boolean" && typeof right === "boolean") return 1;
        if (typeof left === "boolean" && typeof right === "boolean" ||
          (typeof left === "number" || typeof left === "bigint") && (typeof right === "number" || typeof right === "bigint")) {
          if (left < right) return -1;
          if (left > right) return 1;
        } else {
          const leftText = yaml.isScalar(leftNode) ? scalarText(leftNode, yaml) : "";
          const rightText = yaml.isScalar(rightNode) ? scalarText(rightNode, yaml) : "";
          { const t = this.work.tick(leftText.length + rightText.length); if (t) await t; }
          // Key slots are node-charged above; retained bytes are bounded by the
          // text work charged before encoding. Keep charging cached comparisons.
          const compared = compareBytes(leftKey.bytes ??= utf8Encoder.encode(leftText), rightKey.bytes ??= utf8Encoder.encode(rightText));
          if (compared) return compared;
        }
      }
      return first.keys.length - second.keys.length;
    };
    // A cooperative stable merge sort charges every comparison and move.
    for (let width = 1; width < members.length; width *= 2) {
      for (let start = 0; start < members.length; start += width * 2) {
        const end = Math.min(start + width * 2, members.length);
        const middle = Math.min(start + width, end);
        this.work.node(end - start);
        const merged: typeof members = [];
        let left = start;
        let right = middle;
        while (left < middle || right < end) {
          { const t = this.work.tick(); if (t) await t; }
          merged.push(right >= end || left < middle && await compare(members[left]!, members[right]!) <= 0 ? members[left++]! : members[right++]!);
        }
        for (let index = 0; index < merged.length; index++) { { const t = this.work.tick(); if (t) await t; } members[start + index] = merged[index]!; }
      }
    }
    if (yaml.isMap(result)) result.items = members.map(member => member.item as Pair);
    else result.items = members.map(member => member.item as Node);
    return result;
  }

  async contains(input: Candidate, requested: Candidate, depth = 0): Promise<boolean> {
    this.work.depth(depth);
    { const t = this.work.tick(); if (t) await t; }
    const yaml = this.yaml;
    const left = input.node, right = requested.node;
    if (depth === 0 && (yaml.isScalar(left) !== yaml.isScalar(right) ||
      yaml.isSeq(left) !== yaml.isSeq(right) || yaml.isMap(left) !== yaml.isMap(right))) {
      throw new MikeError(`${nodeTag(right, yaml)} cannot check contained in ${nodeTag(left, yaml)}`);
    }
    if (yaml.isScalar(left)) {
      if (!yaml.isScalar(right) || nodeTag(left, yaml) !== nodeTag(right, yaml)) return false;
      if (nodeTag(left, yaml) === "!!null") return true;
      const first = scalarText(left, yaml), second = scalarText(right, yaml);
      { const t = this.work.tick(first.length + second.length); if (t) await t; }
      return nodeTag(left, yaml) === "!!str" ? first.includes(second) : first === second;
    }
    if (yaml.isSeq(left)) {
      for (const wanted of yaml.isSeq(right) ? right.items : [right]) {
        { const t = this.work.tick(); if (t) await t; }
        let found = false;
        for (const item of left.items) {
          if (await this.contains(this.child(item as Node, input), this.child(wanted as Node, requested), depth + 1)) { found = true; break; }
        }
        if (!found) return false;
      }
      return true;
    }
    if (yaml.isMap(left)) {
      if (!yaml.isMap(right)) return false;
      for (const wanted of right.items) {
        { const t = this.work.tick(); if (t) await t; }
        let found = false;
        for (const item of left.items) {
          if (await this.sameKey(item.key as Node, wanted.key as Node, depth + 1)) {
            found = await this.contains(this.child(item.value as Node, input), this.child(wanted.value as Node, requested), depth + 1);
            break;
          }
        }
        if (!found) return false;
      }
      return true;
    }
    throw new MikeError(`${nodeTag(left, yaml)} not yet supported for contains`);
  }

  async sameKey(left: Node, right: Node, depth: number): Promise<boolean> {
    this.work.depth(depth);
    { const t = this.work.tick(); if (t) await t; }
    if (this.yaml.isScalar(left) && this.yaml.isScalar(right)) {
      const first = scalarText(left, this.yaml), second = scalarText(right, this.yaml);
      if (await this.stringTag(left, first) !== await this.stringTag(right, second)) return false;
      if (nodeTag(left, this.yaml) === "!!null") return true;
      { const t = this.work.tick(first.length + second.length); if (t) await t; }
      return first === second;
    }
    if (this.yaml.isSeq(left) && this.yaml.isSeq(right)) {
      if (left.items.length !== right.items.length) return false;
      for (let index = 0; index < left.items.length; index++) {
        if (!await this.sameKey(left.items[index] as Node, right.items[index] as Node, depth + 1)) return false;
      }
      return true;
    }
    if (this.yaml.isMap(left) && this.yaml.isMap(right)) {
      if (left.items.length !== right.items.length) return false;
      for (const first of left.items) {
        let found = false;
        for (const second of right.items) {
          if (await this.sameKey(first.key as Node, second.key as Node, depth + 1)) {
            found = await this.sameKey(first.value as Node, second.value as Node, depth + 1);
            break;
          }
        }
        if (!found) return false;
      }
      return true;
    }
    return false;
  }

  async warnMerge(): Promise<void> {
    if (!this.#warnedMerge) {
      this.#warnedMerge = true;
      const now = new Date();
      const offset = now.getTimezoneOffset();
      const local = new Date(now.getTime() - offset * 60_000).toISOString().slice(0, -1);
      const zone = offset === 0 ? "Z" : `${offset < 0 ? "+" : "-"}${String(Math.floor(Math.abs(offset) / 60)).padStart(2, "0")}:${String(Math.abs(offset) % 60).padStart(2, "0")}`;
      await this.work.write(utf8Encoder.encode(`time=${local}${zone} level=WARN msg="--yaml-fix-merge-anchor-to-spec is false; causing merge anchors to override the existing values which isn't to the yaml spec. This flag will default to true in late 2025. See https://mikefarah.gitbook.io/yq/operators/traverse-read for more details."\n`), true);
    }
  }

  async explode(input: Candidate, depth = 0, active = new Set<Node>()): Promise<Node> {
    this.work.depth(depth);
    { const t = this.work.tick(); if (t) await t; }
    const base = dereference(input, this.yaml, this.work);
    if (active.has(base.node)) throw new MikeError("cyclic YAML alias");
    active.add(base.node);
    try {
      const node = await cloneForExpansion(base.node, this.yaml, this.work);
      if ("anchor" in node) delete node.anchor;
      if (this.yaml.isAlias(input.node)) {
        if (input.node.comment !== undefined) node.comment = input.node.comment;
        if (input.node.commentBefore !== undefined) node.commentBefore = input.node.commentBefore;
        if (input.node.spaceBefore !== undefined) node.spaceBefore = input.node.spaceBefore;
        const edits = this.work.commentEdits.get(input.node);
        if (edits) this.work.commentEdits.set(node, { ...edits });
        const head = this.work.headComments.get(input.node);
        if (head !== undefined) this.work.headComments.set(node, head);
      }
      if (this.yaml.isMap(base.node) && this.yaml.isMap(node)) {
        for (let index = 0; index < base.node.items.length; index++) {
          const pair = base.node.items[index]!;
          if (this.yaml.isNode(pair.key)) node.items[index]!.key = await this.explode({ ...base, node: pair.key }, depth + 1, active);
          if (this.yaml.isNode(pair.value)) node.items[index]!.value = await this.explode({ ...base, node: pair.value }, depth + 1, active);
        }
        const isMerge = (pair: Pair) => this.yaml.isScalar(pair.key) &&
          (pair.key.tag === "tag:yaml.org,2002:merge" || pair.key.tag === undefined && pair.key.value === "<<" && pair.key.type === "PLAIN");
        if (node.items.some(isMerge)) {
          const pairs: Pair[] = [];
          const add = async (pair: Pair) => {
            for (let index = 0; index < pairs.length; index++) {
              if (await this.sameKey(pairs[index]!.key as Node, pair.key as Node, depth + 1)) {
                pairs[index] = pair;
                return;
              }
            }
            pairs.push(pair);
          };
          const blocked = node.items.filter(pair => !isMerge(pair)).map(pair => pair.key as Node);
          const merge = async (pair: Pair) => {
            const sources = this.yaml.isSeq(pair.value) ? [...pair.value.items] : [pair.value];
            if (!this.mergeSpec) sources.reverse();
            for (const source of sources) {
              { const t = this.work.tick(); if (t) await t; }
              if (!this.yaml.isMap(source)) throw new MikeError("merge requires a map or sequence of maps");
              for (const incoming of source.items) {
                if (!this.mergeSpec) { await add(incoming); continue; }
                let overridden = false;
                for (const key of blocked) if (await this.sameKey(key, incoming.key as Node, depth + 1)) { overridden = true; break; }
                if (!overridden) pairs.push(incoming);
              }
              if (this.mergeSpec) for (const pair of source.items) blocked.push(pair.key as Node);
            }
          };
          for (const pair of node.items) {
            { const t = this.work.tick(); if (t) await t; }
            if (isMerge(pair)) {
              if (!this.mergeSpec) await this.warnMerge();
              await merge(pair);
            } else if (this.mergeSpec) pairs.push(pair);
            else await add(pair);
          }
          node.items = pairs;
        }
      } else if (this.yaml.isSeq(base.node) && this.yaml.isSeq(node)) {
        for (let index = 0; index < base.node.items.length; index++) {
          const child = base.node.items[index];
          if (this.yaml.isNode(child)) node.items[index] = await this.explode({ ...base, node: child }, depth + 1, active);
        }
      }
      return node;
    } finally { active.delete(base.node); }
  }

  async entries(input: Candidate, depth = 0, selectedKey?: string): Promise<Map<string, Candidate>> {
    this.work.depth(depth);
    { const t = this.work.tick(); if (t) await t; }
    const base = dereference(input, this.yaml, this.work);
    const entries = new Map<string, Candidate>();
    if (!this.yaml.isMap(base.node)) return entries;
    const node = base.node;
    const isMerge = (key: unknown) => this.yaml.isScalar(key) && (key.tag === "tag:yaml.org,2002:merge" || key.tag === undefined && key.value === "<<" && key.type === "PLAIN");
    const merge = async (incoming: Node) => {
      const source = dereference({ ...base, node: incoming }, this.yaml, this.work);
      const values = this.yaml.isSeq(source.node) ? source.node.items : [source.node];
      for (let index = 0; index < values.length; index++) {
        const selected = values[this.mergeSpec ? values.length - 1 - index : index];
        if (!this.yaml.isNode(selected)) continue;
        for (const [key, child] of await this.entries({ ...source, node: selected }, depth + 1)) { { const t = this.work.tick(); if (t) await t; } entries.set(key, child); }
      }
    };
    if (this.mergeSpec) for (let index = node.items.length - 1; index >= 0; index--) {
      const pair = node.items[index]!;
      { const t = this.work.tick(); if (t) await t; }
      if (isMerge(pair.key) && this.yaml.isNode(pair.value)) await merge(pair.value);
    }
    for (const [slot, pair] of node.items.entries()) {
      { const t = this.work.tick(); if (t) await t; }
      if (isMerge(pair.key)) {
        if (!this.mergeSpec) {
          await this.warnMerge();
          if (this.yaml.isNode(pair.value)) await merge(pair.value);
        }
      } else if (this.yaml.isScalar(pair.key) && this.yaml.isNode(pair.value)) {
        const key = String(pair.key.value);
        // Field lookup still charges every candidate, without allocating unrelated ones.
        // Merge sources retain their full entries and existing precedence/accounting.
        if (selectedKey === undefined || key === selectedKey) entries.set(key, this.child(pair.value, base, node, slot));
        else this.work.node();
      }
    }
    return entries;
  }

  async field(input: Candidate, key: string | number | bigint | boolean | null, create: boolean, omitMissing = false, optional = false): Promise<Candidate[]> {
    let base = dereference(input, this.yaml, this.work);
    if (this.yaml.isScalar(base.node) && base.node.value == null && (create || !omitMissing)) {
      const collection = typeof key === "string" ? new this.yaml.YAMLMap() : new this.yaml.YAMLSeq();
      await replace(base, collection, this.yaml, this.work);
      create = true;
    }
    base = dereference(base, this.yaml, this.work);
    const node = base.node;
    if (this.yaml.isMap(node)) {
      if (key === "<<") for (let slot = node.items.length - 1; slot >= 0; slot--) {
        { const t = this.work.tick(); if (t) await t; }
        const pair = node.items[slot]!;
        if (this.yaml.isScalar(pair.key) && String(pair.key.value) === String(key)) return [this.child(pair.value as Node, base, node, slot)];
      }
      const existing = (await this.entries(base, 0, String(key))).get(String(key));
      if (existing) return [existing];
      if (create) {
        this.work.node(2);
        if (!node.items.length) node.flow = false;
        node.items.push(new this.yaml.Pair(new this.yaml.Scalar(key), new this.yaml.Scalar(null)));
        return [this.child(node.items.at(-1)!.value as Node, base, node, node.items.length - 1)];
      }
      return omitMissing ? [] : [{...this.child(scalar(this.yaml, this.work, null), base), missing: true}];
    }
    if (this.yaml.isSeq(node)) {
      const text = typeof key === "number" && Number.isInteger(key) ? `${key}.0` : String(key);
      const digits = text[0] === "+" || text[0] === "-" ? text.slice(1) : text;
      const integer = (typeof key === "bigint" || typeof key === "string") && digits.length > 0
        && [...digits].every(character => character >= "0" && character <= "9");
      if (!integer) {
        if (optional) return [];
        throw new MikeError(`cannot index array with '${text}' (strconv.ParseInt: parsing ${JSON.stringify(text)}: invalid syntax)`);
      }
      const parsed = BigInt(key!);
      if (parsed !== BigInt.asIntN(64, parsed)) {
        if (optional) return [];
        throw new MikeError(`cannot index array with '${text}' (strconv.ParseInt: parsing ${JSON.stringify(text)}: value out of range)`);
      }
      let index = Number(parsed);
      if (index < 0) index += node.items.length;
      if (index < 0) throw new MikeError(`index [${parsed}] out of range, array size is ${node.items.length}`);
      if (index >= node.items.length) {
        if (!create) return [this.child(scalar(this.yaml, this.work, null), base)];
        if (index >= this.work.limits.maxNodes) throw new MikeError("yq limit exceeded: maxNodes");
        if (!node.items.length) node.flow = false;
        while (node.items.length <= index) { node.items.push(scalar(this.yaml, this.work, null)); { const t = this.work.tick(); if (t) await t; } }
      }
      return [index < node.items.length ? this.child(node.items[index] as Node, base, node, index) : this.child(scalar(this.yaml, this.work, null), base)];
    }
    if (this.yaml.isScalar(node) && node.value == null && (typeof key === "number" || typeof key === "bigint") && key < 0) {
      throw new MikeError(`index [${String(key)}] out of range, array size is 0`);
    }
    return !omitMissing && this.yaml.isScalar(node) && node.value == null ? [{...this.child(scalar(this.yaml, this.work, null), base), missing: true}] : [];
  }

  async merge(left: Node, right: Node, flags: string, depth = 0): Promise<Node> {
    this.work.depth(depth);
    { const t = this.work.tick(); if (t) await t; }
    const yaml = this.yaml;
    const deepArray = flags.includes("d") && yaml.isSeq(left) && yaml.isSeq(right);
    const clobber = flags.includes("c") && !flags.includes("n");
    if (flags.includes("n") && nodeTag(left, yaml) !== "!!null" && !(yaml.isMap(left) && yaml.isMap(right)) && !deepArray) {
      return cloneNode(left, yaml, this.work);
    }
    if (yaml.isMap(right)) {
      const output = await cloneNode(yaml.isMap(left) ? left : right, yaml, this.work) as YAMLMap;
      if (clobber) {
        if (!output.tag) this.work.implicitTags.add(output);
        output.tag = nodeTag(right, yaml).replace(/^!!/u, "tag:yaml.org,2002:");
      }
      if (!yaml.isMap(left)) output.items = [];
      if (!output.items.length) output.flow = false;
      const existingPairs = new Map<string, Pair>();
      for (const pair of output.items) {
        { const t = this.work.tick(); if (t) await t; }
        if (yaml.isScalar(pair.key)) existingPairs.set(String(pair.key.value), pair);
      }
      const incomingPairs = new Map<string, Pair>();
      for (const pair of right.items) {
        { const t = this.work.tick(); if (t) await t; }
        incomingPairs.set(yaml.isScalar(pair.key) ? String(pair.key.value) : "", pair);
      }
      for (const [key, pair] of incomingPairs) {
        { const t = this.work.tick(); if (t) await t; }
        let target = existingPairs.get(key);
        const existing = target !== undefined;
        if (target) target.value = await this.merge(target.value as Node, pair.value as Node, flags, depth + 1);
        else {
          if (flags.includes("?")) continue;
          target = new yaml.Pair(await cloneNode(pair.key as Node, yaml, this.work),
            !yaml.isMap(left) && yaml.isMap(pair.value)
              ? await this.merge(left, pair.value, flags, depth + 1)
              : await cloneNode(pair.value as Node, yaml, this.work));
          output.items.push(target);
        }
        if ((!existing || !flags.includes("n")) && yaml.isNode(target.key) && yaml.isNode(pair.key)) {
          const head = this.work.commentEdits.get(pair.key)?.head_comment ?? this.work.headComments.get(pair.key);
          if (head) {
            const t = this.work.tick(head.length + 1); if (t) await t;
            // The first document's root header may be stored on its first key.
            // Preserve it separately from the incoming key's own header.
            if (existing && target === output.items[0] && target.key.commentBefore && !output.commentBefore && !this.work.headComments.has(target.key)
              && !this.work.commentEdits.get(target.key)?.head_comment && this.work.headComments.has(output)) {
              output.commentBefore = target.key.commentBefore;
            }
            target.key.commentBefore = null;
            this.work.commentEdits.set(target.key, { ...this.work.commentEdits.get(target.key), head_comment: head });
          }
        }
      }
      return output;
    }
    if (yaml.isSeq(left) && yaml.isSeq(right) && (flags.includes("+") || deepArray)) {
      const output = await cloneNode(left, yaml, this.work) as YAMLSeq;
      if (clobber && !flags.includes("+")) {
        if (!output.tag) this.work.implicitTags.add(output);
        output.tag = nodeTag(right, yaml).replace(/^!!/u, "tag:yaml.org,2002:");
      }
      if (flags.includes("+") && !flags.includes("n")) {
        for (const node of right.items) output.items.push(await cloneNode(node as Node, yaml, this.work));
      }
      if (deepArray) for (let index = 0; index < right.items.length; index++) {
        output.items[index] = index < output.items.length
          ? await this.merge(output.items[index] as Node, right.items[index] as Node, flags, depth + 1)
          : await cloneNode(right.items[index] as Node, yaml, this.work);
      }
      return output;
    }
    const output = await cloneNode(right, yaml, this.work);
    if (left.comment !== undefined) output.comment = left.comment;
    if (left.commentBefore !== undefined) output.commentBefore = left.commentBefore;
    if (left.tag && !left.tag.startsWith("tag:yaml.org,2002:") && !clobber) output.tag = left.tag;
    if (clobber && yaml.isScalar(left) && left.tag && !this.work.implicitTags.has(left)) {
      output.tag = nodeTag(right, yaml).replace(/^!!/u, "tag:yaml.org,2002:");
      this.work.implicitTags.delete(output);
    }
    if (yaml.isScalar(left) && yaml.isScalar(output) && left.type !== "PLAIN"
      && left.type !== undefined && nodeTag(left, yaml) === nodeTag(output, yaml)) output.type = left.type;
    if (yaml.isSeq(left) && yaml.isSeq(output)) {
      if (left.flow) output.flow = true;
      if (!clobber) {
        if (left.tag !== undefined) output.tag = left.tag;
        else delete output.tag;
        if (this.work.implicitTags.has(left)) this.work.implicitTags.add(output);
        else this.work.implicitTags.delete(output);
      }
    }
    return output;
  }

  async binary(operator: string, firstCandidate: Candidate, secondCandidate: Candidate): Promise<Node> {
    { const t = this.work.tick(); if (t) await t; }
    const yaml = this.yaml;
    const path = async (candidate: Candidate) => {
      const keys: (string | number)[] = [];
      while (candidate.ancestry) {
        { const t = this.work.tick(); if (t) await t; }
        const { parent, key } = candidate.ancestry;
        keys.push(typeof key === "number" ? key : scalarText(key, yaml));
        candidate = parent;
      }
      return keys.reverse().map((key, index) => typeof key === "number" ? `[${key}]` : `${index ? "." : ""}${key}`).join("");
    };
    let left = firstCandidate.node, right = secondCandidate.node;
    if (operator === "+" && yaml.isAlias(left)) return left;
    if (operator === "+" && nodeTag(left, yaml) === "!!null" && yaml.isAlias(right)) return right;
    if ((operator === "+" || operator === "-") && nodeTag(left, yaml) === "!!null") return cloneNode(right, yaml, this.work);
    if (operator === "+" && yaml.isAlias(right) && !yaml.isSeq(left)) {
      throw new MikeError(` (${await path(secondCandidate)}) cannot be added to a ${nodeTag(left, yaml)} (${await path(firstCandidate)})`);
    }
    if (operator === "+" && nodeTag(right, yaml) === "!!null") {
      if (yaml.isScalar(left) && left.tag && !left.tag.startsWith("tag:yaml.org,2002:")) {
        const source = scalarText(left, yaml);
        const tag = customNumericTag(source)
          ?? (["true", "True", "TRUE", "false", "False", "FALSE"].includes(source) ? "!!bool"
            : ["", "~", "null", "Null", "NULL"].includes(source) ? "!!null" : "!!str");
        if (tag !== "!!str") throw new MikeError(`${tag} cannot be added to !!null`);
        return cloneNode(left, yaml, this.work);
      }
      if (yaml.isMap(left)) {
        throw new MikeError(`!!null (${await path(secondCandidate)}) cannot be added to a ${nodeTag(left, yaml)} (${await path(firstCandidate)})`);
      }
      if (["!!bool", "!!int", "!!float"].includes(nodeTag(left, yaml))) throw new MikeError(`${nodeTag(left, yaml)} cannot be added to !!null`);
    }
    if (operator.startsWith("*")) {
      if (nodeTag(right, yaml) === "!!null") return cloneNode(left, yaml, this.work);
      if (yaml.isAlias(left) && (yaml.isCollection(right) || yaml.isAlias(right))
        || yaml.isCollection(left) && yaml.isAlias(right)) {
        throw new MikeError(`cannot multiply ${yaml.isAlias(left) ? "" : nodeTag(left, yaml)} with ${yaml.isAlias(right) ? "" : nodeTag(right, yaml)}`);
      }
      if (nodeTag(left, yaml) === "!!null" && !yaml.isCollection(right)) throw new MikeError(`cannot multiply !!null with ${nodeTag(right, yaml)}`);
      if (yaml.isMap(left) && yaml.isMap(right) || yaml.isSeq(left) && yaml.isSeq(right) || nodeTag(left, yaml) === "!!null" && yaml.isCollection(right)) {
        return this.merge(left, right, operator.slice(1));
      }
      // Native yq infers numeric aliases from their names, not their targets.
      for (const side of [0, 1]) {
        const node = side === 0 ? left : right;
        const partner = side === 0 ? right : left;
        if (!yaml.isAlias(node) || !["!!int", "!!float", "!!str"].includes(nodeTag(partner, yaml))) continue;
        const tag = customNumericTag(node.source);
        if (tag === "!!int" || tag === "!!float") {
          const float = tag === "!!float" || nodeTag(partner, yaml) === "!!float";
          const text = node.source.replaceAll("_", "");
          if (float && (!Number.isFinite(Number(text)) || text.toLowerCase().includes("x") || text.toLowerCase().includes("b") || text.toLowerCase().includes("o"))) {
            throw new MikeError(`strconv.ParseFloat: parsing ${JSON.stringify(node.source)}: invalid syntax`);
          }
          const numeric = scalar(yaml, this.work, float ? Number(text) : parseInteger(node.source), float);
          if (yaml.isScalar(numeric)) numeric.source = node.source;
          if (side === 0) left = numeric;
          else right = numeric;
        } else if (nodeTag(partner, yaml) === "!!float") {
          throw new MikeError(`cannot multiply ${side === 0 ? "" : "!!float"} with ${side === 0 ? "!!float" : ""}`);
        } else if (side === 0) {
          parseInteger(node.source);
        }
      }
      operator = "*";
    }
    if (operator === "+" && yaml.isMap(left) && yaml.isMap(right)) {
      const output = await cloneNode(left, yaml, this.work) as YAMLMap;
      for (const pair of right.items) {
        const key = yaml.isScalar(pair.key) ? String(pair.key.value) : "";
        const existing = output.items.find(item => yaml.isScalar(item.key) && String(item.key.value) === key);
        if (existing) existing.value = await cloneNode(pair.value as Node, yaml, this.work);
        else output.items.push(new yaml.Pair(await cloneNode(pair.key as Node, yaml, this.work), await cloneNode(pair.value as Node, yaml, this.work)));
      }
      return output;
    }
    if (operator === "+" && yaml.isSeq(left)) {
      const result = await cloneNode(left, yaml, this.work) as YAMLSeq;
      if (!result.items.length) result.flow = false;
      const members = yaml.isSeq(right) ? right.items : nodeTag(right, yaml) === "!!null" ? [] : [right];
      for (const node of members) {
        const member = yaml.isAlias(node) ? node : await cloneNode(node as Node, yaml, this.work);
        const first = left.items[0];
        if (!yaml.isSeq(right) && yaml.isNode(first)) {
          if (yaml.isScalar(member)) member.type = yaml.isScalar(first) ? first.type ?? "PLAIN" : "PLAIN";
          if (yaml.isCollection(member)) member.flow = yaml.isCollection(first) && first.flow === true;
          if (!first.tag || this.work.implicitTags.has(first)) this.work.implicitTags.add(member);
          else {
            member.tag = `tag:yaml.org,2002:${nodeTag(member, yaml).slice(2)}`;
            this.work.implicitTags.delete(member);
          }
        }
        result.items.push(member);
      }
      return result;
    }
    if (operator === "-" && yaml.isSeq(left) && yaml.isSeq(right)) {
      const result = await cloneNode(left, yaml, this.work) as YAMLSeq;
      let retained = 0;
      for (const item of result.items) {
        { const t = this.work.tick(); if (t) await t; }
        let removed = false;
        for (const unwanted of right.items) {
          if (await this.sameKey(item as Node, unwanted as Node, 0)) { removed = true; break; }
        }
        if (!removed) result.items[retained++] = item;
      }
      result.items.length = retained;
      return result;
    }
    if (operator === "==" || operator === "!=") {
      let equal = false;
      if (nodeTag(left, yaml) === "!!null") equal = nodeTag(right, yaml) === "!!null";
      else if (yaml.isScalar(left) && yaml.isScalar(right)) {
        // Mike yq compares scalar spellings, including across YAML tags. Keep
        // source precision and spelling instead of coercing numbers or booleans.
        equal = await this.match(scalarText(left, yaml), scalarText(right, yaml));
      }
      return scalar(yaml, this.work, operator === "==" ? equal : !equal);
    }
    if ([">", "<", ">=", "<="].includes(operator)) {
      if (yaml.isMap(left)) throw new MikeError("maps not yet supported for comparison");
      if (yaml.isSeq(left)) throw new MikeError("arrays not yet supported for comparison");
      if (!yaml.isScalar(right)) throw new MikeError(`${nodeTag(right, yaml)} (${await path(secondCandidate)}) cannot be subtracted from ${nodeTag(left, yaml)}`);
      const leftText = yaml.isAlias(left) ? left.source : scalarText(left, yaml);
      const rightText = scalarText(right, yaml);
      const leftTag = await this.stringTag(left, leftText);
      const rightTag = await this.stringTag(right, rightText);
      const orEqual = operator.endsWith("=");
      const dateTime = nodeTag(left, yaml) === "!!timestamp" || leftTag === "!!str" && isTimestamp(leftText);
      let first: number | bigint, second: number | bigint;
      if (dateTime || leftTag === "!!str" && rightTag === "!!str") {
        { const t = this.work.tick(leftText.length + rightText.length); if (t) await t; }
        first = compareBytes(utf8Encoder.encode(leftText), utf8Encoder.encode(rightText));
        second = 0;
      } else if (leftTag === "!!int" && rightTag === "!!int") {
        first = parseInteger(leftText); second = parseInteger(rightText);
      } else if (["!!int", "!!float"].includes(leftTag) && ["!!int", "!!float"].includes(rightTag)) {
        first = parseScalarFloat(leftText); second = parseScalarFloat(rightText);
      } else if (leftTag === "!!null" || rightTag === "!!null") {
        return scalar(yaml, this.work, orEqual && leftTag === rightTag);
      } else throw new MikeError(`${nodeTag(left, yaml)} not yet supported for comparison`);
      return scalar(yaml, this.work, operator === ">" ? first > second : operator === "<" ? first < second : operator === ">=" ? first >= second : first <= second);
    }
    if (operator === "+" && (yaml.isCollection(left) || yaml.isCollection(right))) {
      throw new MikeError(`${nodeTag(right, yaml)} (${await path(secondCandidate)}) cannot be added to a ${nodeTag(left, yaml)} (${await path(firstCandidate)})`);
    }
    if (operator === "-") {
      if (yaml.isMap(left)) throw new MikeError("maps not yet supported for subtraction");
      if (yaml.isCollection(left) || yaml.isCollection(right)) {
        throw new MikeError(`${nodeTag(right, yaml)} (${await path(secondCandidate)}) cannot be subtracted from ${nodeTag(left, yaml)}`);
      }
      if (nodeTag(left, yaml) === "!!str" && !this.#dateLayout) throw new MikeError("strings cannot be subtracted");
    }
    if (operator === "*" && (yaml.isCollection(left) || yaml.isCollection(right))) {
      throw new MikeError(`cannot multiply ${nodeTag(left, yaml)} with ${nodeTag(right, yaml)}`);
    }
    if ((operator === "+" || operator === "-") && (nodeTag(left, yaml) === "!!timestamp" || this.#dateLayout && nodeTag(left, yaml) === "!!str")) {
      const source = scalarText(left, yaml), duration = scalarText(right, yaml);
      { const t = this.work.tick(source.length + duration.length); if (t) await t; }
      let text: string;
      if (this.#dateLayout) {
        const parsed = parseDateTime(source, this.#dateLayout);
        const shifted = parseDateTime(timestampArithmetic(formatDateTime(parsed), duration, operator === "-"));
        text = formatDateTime({ ...shifted, zone: parsed.zone }, this.#dateLayout);
      } else text = timestampArithmetic(source, duration, operator === "-");
      if (utf8ByteLength(text) > this.work.limits.maxScalarBytes) throw new MikeError("yq limit exceeded: maxScalarBytes");
      const result = await cloneNode(left, yaml, this.work);
      if (yaml.isScalar(result)) { result.value = text; result.source = text; }
      return result;
    }
    const first = value(left, yaml);
    const second = operator === "*" && yaml.isAlias(right) ? right.source : value(right, yaml);
    if (operator === "*" && (typeof first === "string" && (typeof second === "bigint" || typeof second === "number")
      || typeof second === "string" && (typeof first === "bigint" || typeof first === "number"))) {
      const stringNode = typeof first === "string" ? left : right;
      const countNode = typeof first === "string" ? right : left;
      if (nodeTag(countNode, yaml) !== "!!int") throw new MikeError(`cannot multiply ${nodeTag(left, yaml)} with ${nodeTag(right, yaml)}`);
      const error = hexIntegerError(countNode, yaml);
      if (error) throw new MikeError(error);
      const count = BigInt(typeof first === "string" ? second as number | bigint : first as number | bigint);
      if (count !== BigInt.asIntN(64, count)) throw new MikeError(`strconv.ParseInt: parsing ${JSON.stringify(scalarText(countNode, yaml))}: value out of range`);
      if (count < 0n) throw new MikeError(`cannot repeat string by a negative number (${count})`);
      const text = typeof first === "string" ? first : second as string;
      const bytes = utf8ByteLength(text) * Number(count);
      if (bytes > this.work.limits.maxScalarBytes) throw new MikeError("yq limit exceeded: maxScalarBytes");
      { const t = this.work.tick(bytes + 1); if (t) await t; }
      const node = await cloneNode(stringNode, yaml, this.work);
      if (yaml.isAlias(node)) {
        node.source = text.repeat(Number(count));
        if (!node.source) throw new MikeError("yaml: alias value must not be empty");
      }
      if (yaml.isScalar(node)) {
        const repeated = text.repeat(Number(count));
        node.value = repeated;
        node.source = repeated;
      }
      return node;
    }
    if (operator === "+" && (typeof first === "string" || typeof second === "string")) {
      const text = scalarText(left, yaml) + (typeof first === "string" && second === null ? "" : scalarText(right, yaml));
      const result = scalar(yaml, this.work, text);
      if (yaml.isScalar(result) && yaml.isScalar(left)) {
        if (left.type !== undefined) result.type = left.type;
        if (left.anchor !== undefined) result.anchor = left.anchor;
      }
      if (left.tag && !this.work.implicitTags.has(left)) result.tag = "tag:yaml.org,2002:str";
      return result;
    }
    if ((typeof first !== "number" && typeof first !== "bigint") || (typeof second !== "number" && typeof second !== "bigint")) {
      if (operator === "+" || operator === "-") throw new MikeError(`${nodeTag(left, yaml)} cannot be added to ${nodeTag(right, yaml)}`);
      throw new MikeError(`cannot ${operator === "*" ? "multiply" : operator} ${nodeTag(left, yaml)} with ${nodeTag(right, yaml)}`);
    }
    if (typeof first === "bigint" && typeof second === "bigint" && operator !== "/") {
      const error = hexIntegerError(left, yaml) ?? hexIntegerError(right, yaml);
      if (error) throw new MikeError(error);
      if (first !== BigInt.asIntN(64, first) || second !== BigInt.asIntN(64, second)) throw new MikeError("integer arithmetic operand is outside int64 range");
      if (["+", "-", "*", "%"].includes(operator) && (operator !== "%" || second !== 0n)) {
        const sum = operator === "+" ? first + second : operator === "-" ? first - second : operator === "*" ? first * second : first % second;
        if (sum !== BigInt.asIntN(64, sum)) throw new MikeError(`${first} ${operator} ${second} overflows int64`);
        const result = await cloneNode(left, yaml, this.work);
        if (yaml.isScalar(result)) {
          result.value = sum;
          result.source = sum.toString();
          const text = scalarText(left, yaml);
          const spelling = text.startsWith("-") || text.startsWith("+") ? text.slice(1) : text;
          if (spelling.startsWith("0x") || spelling.startsWith("0X")) { result.format = "HEX"; result.source = `0x${sum.toString(16).toUpperCase()}`; }
          else if (spelling.startsWith("0o")) { result.format = "OCT"; result.source = `0o${sum.toString(8)}`; }
        }
        return result;
      }
    }
    const float = operator === "/" || nodeTag(left, yaml) === "!!float" || nodeTag(right, yaml) === "!!float";
    const firstNumber = float ? parseScalarFloat(scalarText(left, yaml)) : Number(first);
    const secondNumber = float ? parseScalarFloat(scalarText(right, yaml)) : Number(second);
    const result = scalar(yaml, this.work, operator === "+" ? firstNumber + secondNumber : operator === "-" ? firstNumber - secondNumber : operator === "*" ? firstNumber * secondNumber : operator === "/" ? firstNumber / secondNumber : firstNumber % secondNumber, float);
    if (operator === "*" && yaml.isAlias(firstCandidate.node)) result.tag = "";
    return result;
  }

  async has(key: Candidate | undefined, inputs: Candidate[]): Promise<Candidate[]> {
    const yaml = this.yaml;
    const requested = !key ? "" : this.work.emptyMapLiterals.has(key.node) ? "{}" : yaml.isAlias(key.node) ? key.node.source : yaml.isScalar(key.node) ? scalarText(key.node, yaml) : "";
    { const t = this.work.tick(requested.length); if (t) await t; }
    const output: Candidate[] = [];
    for (const input of inputs) {
      { const t = this.work.tick(); if (t) await t; }
      let result = false;
      if (yaml.isMap(input.node)) {
        for (const pair of input.node.items) {
          const text = yaml.isAlias(pair.key) ? pair.key.source : yaml.isScalar(pair.key) ? scalarText(pair.key, yaml) : "";
          { const t = this.work.tick(1 + text.length); if (t) await t; }
          if (text === requested) { result = true; break; }
        }
      } else if (yaml.isSeq(input.node) && key && nodeTag(key.node, yaml) === "!!int") {
        if (!/^[+-]?[0-9]+$/u.test(requested)) throw new MikeError(`strconv.ParseInt: parsing ${JSON.stringify(requested)}: invalid syntax`);
        const index = BigInt(requested);
        if (index !== BigInt.asIntN(64, index)) throw new MikeError(`strconv.ParseInt: parsing ${JSON.stringify(requested)}: value out of range`);
        result = index >= 0n && index < BigInt(input.node.items.length);
      }
      const candidate = this.child(scalar(yaml, this.work, result), input);
      if (input.isDocumentRoot) candidate.outputOrigin = { fileIndex: 0, documentIndex: 0 };
      output.push(candidate);
    }
    return output;
  }

  async stringTag(node: Node, text: string): Promise<string> {
    const yaml = this.yaml;
    const tag = nodeTag(node, yaml);
    let inferred = tag;
    if (text.length && (yaml.isScalar(node) || yaml.isAlias(node)) && !tag.startsWith("!!")) {
      try {
        const [document] = await decodeDocuments(text, "-", 0, "yaml", yaml, this.work, undefined, true);
        const parsed = document?.doc.contents;
        if (parsed) {
          inferred = nodeTag(parsed, yaml);
          if (yaml.isScalar(parsed) && parsed.type === "PLAIN" && !parsed.tag) {
            inferred = customNumericTag(parsed.source ?? "") ?? inferred;
            if (isTimestamp(parsed.source ?? "")) inferred = "!!timestamp";
          }
        }
      } catch (error) {
        if (!(error instanceof MikeError && error.message.startsWith("bad file '"))) throw error;
      }
    }
    return inferred;
  }

  async stringSeparator(name: "split" | "join", argument: Candidate | undefined, inputs: Candidate[]): Promise<Candidate[]> {
    const yaml = this.yaml;
    const spelling = (node: Node | undefined) => !node ? "" : this.work.emptyMapLiterals.has(node) ? "{}" : yaml.isAlias(node) ? node.source : yaml.isScalar(node) ? scalarText(node, yaml) : "";
    const separator = spelling(argument?.node);
    { const t = this.work.tick(separator.length); if (t) await t; }
    const output: Candidate[] = [];
    for (const input of inputs) {
      { const t = this.work.tick(); if (t) await t; }
      const tag = nodeTag(input.node, yaml);
      if (name === "join") {
        if (!yaml.isSeq(input.node)) throw new MikeError(`cannot join with ${tag}, can only join arrays of scalars`);
        const separatorBytes = utf8ByteLength(separator);
        const parts: string[] = [];
        let bytes = 0;
        for (const member of input.node.items) {
          const text = nodeTag(member as Node, yaml) === "!!null" ? "" : spelling(member as Node);
          { const t = this.work.tick(1 + text.length + (parts.length ? separator.length : 0)); if (t) await t; }
          bytes += utf8ByteLength(text) + (parts.length ? separatorBytes : 0);
          if (bytes > this.work.limits.maxScalarBytes) throw new MikeError("yq limit exceeded: maxScalarBytes");
          parts.push(text);
        }
        output.push(this.child(scalar(yaml, this.work, parts.join(separator)), input));
        continue;
      }
      if (tag === "!!null") continue;
      const text = spelling(input.node);
      { const t = this.work.tick(text.length); if (t) await t; }
      const inferred = await this.stringTag(input.node, text);
      if (inferred !== "!!str") throw new MikeError(`cannot split ${tag}, can only split strings`);
      const node = new yaml.YAMLSeq(); this.work.node();
      if (!separator) {
        for (const part of text) { { const t = this.work.tick(); if (t) await t; } node.items.push(scalar(yaml, this.work, part)); }
      } else if (text) {
        let start = 0;
        while (true) {
          { const t = this.work.tick(); if (t) await t; }
          const end = text.indexOf(separator, start);
          node.items.push(scalar(yaml, this.work, text.slice(start, end < 0 ? text.length : end)));
          if (end < 0) break;
          start = end + separator.length;
        }
      }
      output.push(this.child(node, input));
    }
    return output;
  }

  async run(expression: Expression, inputs: Candidate[], create = false, depth = 0, omitMissing = false, variables: ReadonlyMap<string, Candidate[]> = new Map()): Promise<Candidate[]> {
    this.work.depth(depth);
    // Unwind the JavaScript stack before recursively evaluating child expressions.
    await this.work.tick();
    const next = (body: Expression, values = inputs, writable = create, readOnly = omitMissing) => this.run(body, values, writable, depth + 1, readOnly, variables);
    const yaml = this.yaml;
    if (expression.kind === "variable") {
      const bound = variables.get(expression.name);
      if (!bound || omitMissing && bound[0]!.missing) return [];
      this.work.node();
      return bound;
    }
    if (expression.kind === "bind" || expression.kind === "reduce") {
      const output: Candidate[] = [];
      const scoped = new Map(variables);
      this.work.node(variables.size);
      const bind = async (item: Candidate) => {
        // Values own their children; cloned aliases still refer to the live source.
        // Keep ancestry for parent/path, but detach writable source locations.
        const saved = { ...item, node: await cloneNode(item.node, yaml, this.work), copiedChildren: true as const };
        // Reductions retain synthesized null values even in readonly collections.
        if (expression.kind === "reduce") delete saved.missing;
        delete saved.parent;
        delete saved.slot;
        if (item.node === item.document.doc.contents) {
          const original = item.document.doc;
          this.work.node();
          const doc = Object.create(Object.getPrototypeOf(original), Object.getOwnPropertyDescriptors(original)) as typeof original;
          doc.contents = saved.node;
          saved.document = { ...item.document, doc };
          const header = this.work.documentContentComments.get(original);
          if (header !== undefined) this.work.documentContentComments.set(doc, header);
          const footer = this.work.documentFootCommentNodes.get(original);
          if (footer && yaml.isCollection(item.node) && yaml.isCollection(saved.node)) {
            for (let index = 0; index < item.node.items.length; index++) {
              { const t = this.work.tick(); if (t) await t; }
              if ((yaml.isMap(item.node) ? item.node.items[index]!.key : item.node.items[index]) === footer) {
                this.work.documentFootCommentNodes.set(doc, (yaml.isMap(saved.node) ? saved.node.items[index]!.key : saved.node.items[index]) as Node);
                break;
              }
            }
          }
        }
        scoped.set(expression.name, [saved]);
      };
      if (expression.kind === "reduce") {
        const items = await next(expression.source, inputs, false);
        let accumulator = await next(expression.initial, inputs, false);
        for (const item of items) {
          await bind(item);
          accumulator = await this.run(expression.body, accumulator, create, depth + 1, omitMissing, scoped);
        }
        return accumulator;
      }
      const groups = inputs.every(input => input.isDocumentRoot) ? [inputs] : inputs.map(input => [input]);
      for (const group of groups) {
        const items = await next(expression.source, group, false, true);
        // An empty binding still evaluates its body without changing the outer scope.
        for (const item of items.length ? items : [undefined]) {
          if (item) await bind(item);
          output.push(...await this.run(expression.body, group, create, depth + 1, omitMissing, item ? scoped : variables));
        }
      }
      this.work.node(output.length);
      return output;
    }
    if (expression.kind === "identity") return inputs;
    if (expression.kind === "group") return next(expression.body);
    if (expression.kind === "literal") return Array.from({length: Math.max(1, inputs.length)}, () => {
      const node = scalar(yaml, this.work, expression.value, typeof expression.value === "number");
      if (yaml.isScalar(node) && expression.source !== undefined) node.source = expression.source;
      this.work.node();
      return {node, isDerived: true, document: {
        doc: new yaml.Document(node), filename: "", fileIndex: 0, documentIndex: 0, format: "yaml",
      }, outputOrigin: {fileIndex: 0, documentIndex: 0}};
    });
    if (expression.kind === "interpolate") {
      const output: Candidate[] = [];
      for (const input of inputs) {
        const fragments: string[] = [];
        let bytes = 0;
        for (const part of expression.parts) {
          let text = part;
          if (typeof text !== "string") {
            const match = (await next(text, [input], false))[0];
            const candidate = match && dereference(match, yaml, this.work);
            text = !candidate ? "" : yaml.isScalar(candidate.node) ? scalarText(candidate.node, yaml)
              : (await encodeNative(candidate, { format: "yaml", indent: 2, unwrap: true, compactSequence: false }, yaml, this.work)).trimEnd();
          }
          bytes += utf8ByteLength(text);
          if (bytes > this.work.limits.maxScalarBytes) throw new MikeError("yq limit exceeded: maxScalarBytes");
          { const t = this.work.tick(); if (t) await t; }
          fragments.push(text);
        }
        output.push(this.child(scalar(yaml, this.work, fragments.join("")), input));
      }
      return output;
    }
    if (expression.kind === "field") {
      const output: Candidate[] = [];
      for (const base of await next(expression.base)) for (const key of await next(expression.key, [base], false)) output.push(...await this.field(base, value(key.node, yaml), create, omitMissing, expression.optional));
      return output;
    }
    if (expression.kind === "slice") {
      const output: Candidate[] = [];
      for (const input of await next(expression.base)) {
        const base = input;
        const index = async (bound: Expression): Promise<bigint> => {
          const matches = await next(bound, [base], false);
          if (matches.length !== 1) throw new MikeError(`expected to find 1 number, got ${matches.length} instead`);
          const text = String(value(matches[0]!.node, yaml));
          if (!/^[+-]?[0-9]+$/u.test(text)) throw new MikeError(`strconv.ParseInt: parsing ${JSON.stringify(text)}: invalid syntax`);
          const result = BigInt(text);
          if (result !== BigInt.asIntN(64, result)) throw new MikeError(`strconv.ParseInt: parsing ${JSON.stringify(text)}: value out of range`);
          return result;
        };
        const start = await index(expression.start);
        const end = await index(expression.end);
        const clamp = (offset: bigint, length: number) => {
          const relative = offset < 0n ? offset + BigInt(length) : offset;
          return relative < 0n ? 0 : relative > BigInt(length) ? length : Number(relative);
        };
        if (yaml.isScalar(base.node) && typeof base.node.value === "string") {
          let length = 0;
          for (const character of base.node.value) { { const t = this.work.tick(character.length); if (t) await t; } length++; }
          const first = clamp(start, length);
          const last = clamp(end, length);
          const selected: string[] = [];
          let position = 0;
          for (const character of base.node.value) {
            { const t = this.work.tick(character.length); if (t) await t; }
            if (position >= first && position < last) selected.push(character);
            position++;
          }
          const node = await cloneNode(base.node, yaml, this.work);
          if (yaml.isScalar(node)) { node.value = selected.join(""); node.source = node.value as string; }
          output.push(this.child(node, base));
        } else {
          const members: Node[] = [];
          if (yaml.isSeq(base.node)) for (const member of base.node.items) { { const t = this.work.tick(); if (t) await t; } members.push(member as Node); }
          else if (yaml.isMap(base.node)) for (const pair of base.node.items) { { const t = this.work.tick(); if (t) await t; } members.push(pair.key as Node, pair.value as Node); }
          this.work.node();
          const node = new yaml.YAMLSeq();
          if (yaml.isAlias(base.node)) node.tag = "";
          else if (base.node.tag !== undefined || !yaml.isSeq(base.node)) node.tag = base.node.tag ?? `tag:yaml.org,2002:${nodeTag(base.node, yaml).slice(2)}`;
          for (let position = clamp(start, members.length); position < clamp(end, members.length); position++) node.items.push(await cloneNode(members[position]!, yaml, this.work));
          output.push(this.child(node, base));
        }
      }
      return output;
    }
    if (expression.kind === "iterate" || expression.kind === "recursive") {
      const output: Candidate[] = [];
      for (const input of inputs) {
        if (expression.kind === "recursive") {
          output.push(input);
          if (yaml.isAlias(input.node)) continue;
        }
        const base = dereference(input, yaml, this.work);
        const children: Candidate[] = [];
        if (yaml.isMap(base.node)) {
          if (expression.kind === "recursive") base.node.items.forEach((pair, slot) => {
            if (expression.includeKeys) children.push({ ...this.child(pair.key as Node, base, base.node as YAMLMap, slot), keyNode: true });
            children.push(this.child(pair.value as Node, base, base.node as YAMLMap, slot));
          });
          else children.push(...(await this.entries(base)).values());
        }
        else if (yaml.isSeq(base.node)) base.node.items.forEach((node, slot) => children.push(this.child(node as Node, base, base.node as YAMLSeq, slot)));
        if (expression.kind === "recursive") for (const child of children) output.push(...await next(expression, [child]));
        else output.push(...children);
      }
      this.work.node(output.length);
      return output;
    }
    if (expression.kind === "pipe") return next(expression.right, await next(expression.left));
    if (expression.kind === "array") {
      if (!inputs.length) {
        this.work.node(2);
        const node = new yaml.YAMLSeq();
        return [{node, isDerived: true, document: {
          doc: new yaml.Document(node), filename: "", fileIndex: 0, documentIndex: 0, format: "yaml",
        }, outputOrigin: {fileIndex: 0, documentIndex: 0}}];
      }
      const output: Candidate[] = [];
      const groups = inputs.length && inputs.every(input => input.isDocumentRoot) ? [inputs] : inputs.map(input => [input]);
      // Native eval-all collects document roots in a readonly context, inherited
      // by nested expressions. Ordinary eval and traversed inputs keep missing fields.
      const readOnly = omitMissing || inputs.every(input => input.evaluateTogether);
      for (const group of groups) {
        this.work.node();
        const node = new yaml.YAMLSeq();
        if (expression.body) for (const input of group) {
          for (const candidate of await next(expression.body, [input], false, readOnly)) node.items.push(yaml.isAlias(candidate.node) ? candidate.node : await cloneNode(candidate.node, yaml, this.work));
        }
        const candidate = this.child(node, group[0]!);
        if (group[0]!.isDocumentRoot) candidate.outputOrigin = { fileIndex: 0, documentIndex: 0 };
        output.push(candidate);
      }
      return output;
    }
    if (expression.kind === "object") {
      const output: Candidate[] = [];
      const groups = expression.fields.length && inputs.length ? inputs.map(input => [input]) : [[]];
      for (const group of groups) {
        const input = group[0] ?? (await next({kind: "literal", value: null}, [], false))[0]!;
        this.work.node();
        let nodes = [new yaml.YAMLMap()];
        for (const field of expression.fields) {
          const keys = await next(field.key, group, false);
          if (!field.value) {
            if (nodes.some(node => node.items.length)) throw new MikeError("CollectObject: mismatching node sizes; are you creating a map with mismatching key value pairs?");
            nodes = [];
            break;
          }
          const candidates = await next(field.value, group, false);
          const expanded: YAMLMap[] = [];
          if (!nodes.length) { this.work.node(); nodes.push(new yaml.YAMLMap()); }
          for (const node of nodes) for (const key of keys) for (const candidate of candidates) {
            const result = await cloneNode(node, yaml, this.work) as YAMLMap;
            let existing: (typeof result.items)[number] | undefined;
            for (const pair of result.items) {
              if (await this.sameKey(pair.key as Node, key.node, depth + 1)) { existing = pair; break; }
            }
            const value = await cloneNode(candidate.node, yaml, this.work);
            if (existing) existing.value = value;
            else result.items.push(new yaml.Pair(await cloneNode(key.node, yaml, this.work), value));
            expanded.push(result);
          }
          nodes = expanded;
        }
        for (const node of nodes) if (node.items.length || !expression.fields.length) {
          if (!expression.fields.length) this.work.emptyMapLiterals.add(node);
          const candidate = this.child(node, input);
          delete candidate.ancestry;
          output.push(candidate);
        }
      }
      return output;
    }
    if (expression.kind === "binary") {
      const operator = expression.operator;
      if (operator === ";") return [];
      if (operator === ",") {
        const left = await next(expression.left);
        const right = await next(expression.right);
        // Native comma appends a shared result list only once, but always creates
        // a new list. Separate selections and equal values remain separate.
        this.work.node(left.length + (left === right ? 0 : right.length));
        return left === right ? [...left] : [...left, ...right];
      }
      if (["=", "=c", "|=", "+=", "-="].includes(operator) || operator.startsWith("*=")) {
        const attribute = expression.left.kind === "pipe" && expression.left.right.kind === "call" && ["tag", "style", "anchor", "alias", "head_comment", "line_comment", "foot_comment", "comments"].includes(expression.left.right.name) ? expression.left.right.name : undefined;
        if (expression.left.kind === "call" && ["anchor", "alias", "head_comment", "line_comment", "foot_comment", "comments"].includes(expression.left.name)) throw new MikeError(`'${expression.left.name}' expects 2 args but there is 1`);
        const lhs = attribute && expression.left.kind === "pipe" ? expression.left.left : expression.left;
        const targets = await next(lhs, inputs, true);
        const compound = ["+=", "-="].includes(operator) || operator.startsWith("*=");
        const updates = compound || operator === "|=" ? undefined : await next(expression.right, inputs, false, true);
        // Update children before parents, as yq does: replacing a parent can
        // otherwise detach the descendants still waiting to be updated.
        for (let index = 0; index < targets.length; index++) {
          const target = targets[operator === "|=" && !attribute ? targets.length - 1 - index : index]!;
          if (compound) {
            // Earlier RHS expressions may have replaced a later target's value.
            if (target.parent) target.node = (yaml.isMap(target.parent) ? target.parent.items[target.slot!]![target.keyNode ? "key" : "value"] : target.parent.items[target.slot!]) as Node;
            else if (target.isDocumentRoot) target.node = target.document.doc.contents!;
            // Each RHS result uses the original target, while later targets see earlier updates.
            const original = { ...target, node: await cloneNode(target.node, yaml, this.work) };
            const groups = inputs.every(input => input.isDocumentRoot) ? [inputs] : inputs.map(input => [input]);
            for (const group of groups) {
              const candidates = await next(expression.right, group, false, true);
              const values: Node[] = [];
              for (const candidate of candidates) values.push(await this.binary(operator.replace("=", ""), original, candidate));
              for (const updated of values) {
                await replace(target, updated, yaml, this.work, operator.includes("c"));
                if (operator === "+=" && yaml.isSeq(updated) && updated.items.length > 0 && yaml.isSeq(target.node)) target.node.flow = updated.flow === true;
                if (!yaml.isAlias(target.node)) {
                  if ("anchor" in updated) target.node.anchor = updated.anchor;
                  else if (operator.startsWith("*=") && yaml.isCollection(updated)) delete target.node.anchor;
                }
              }
            }
            continue;
          }
          const candidates = updates ?? (await next(expression.right, [target], false)).slice(0, 1);
          for (const candidate of candidates) {
            if (attribute) {
              if (attribute === "comments" || attribute.endsWith("_comment")) {
                const text = yaml.isScalar(candidate.node) ? scalarText(candidate.node, yaml) : yaml.isAlias(candidate.node) ? candidate.node.source : "";
                await assignComment(target, attribute, text, yaml, this.work);
                break;
              }
              if (attribute === "alias") {
                const name = yaml.isScalar(candidate.node) ? scalarText(candidate.node, yaml) : yaml.isAlias(candidate.node) ? candidate.node.source : "";
                if (name) {
                  this.work.node();
                  await replace(target, new yaml.Alias(name), yaml, this.work);
                }
                break;
              }
              if (attribute === "anchor") {
                const name = this.work.emptyMapLiterals.has(candidate.node) ? "{}" : yaml.isAlias(candidate.node) ? candidate.node.source : yaml.isScalar(candidate.node) ? scalarText(candidate.node, yaml) : "";
                Object.assign(target.node, {anchor: name});
                break;
              }
              const text = String(value(candidate.node, yaml));
              if (attribute === "tag") {
                if (!target.node.tag || this.work.implicitTags.has(target.node)) this.work.implicitTags.add(target.node);
                target.node.tag = text.startsWith("!!") ? `tag:yaml.org,2002:${text.slice(2)}` : text;
                if (yaml.isScalar(target.node) && text === "!!str") target.node.value = scalarText(target.node, yaml);
              } else {
                if (!["", "single", "double", "literal", "folded", "flow", "tagged"].includes(text)) throw new MikeError(`unknown style ${text}`);
                if (text === "tagged") {
                  const tag = nodeTag(target.node, yaml);
                  target.node.tag ??= tag.startsWith("!!") ? `tag:yaml.org,2002:${tag.slice(2)}` : tag;
                  this.work.implicitTags.delete(target.node);
                } else this.work.implicitTags.add(target.node);
                if (yaml.isScalar(target.node)) target.node.type = text === "single" ? "QUOTE_SINGLE" : text === "double" ? "QUOTE_DOUBLE" : text === "literal" ? "BLOCK_LITERAL" : text === "folded" ? "BLOCK_FOLDED" : "PLAIN";
                else if (yaml.isCollection(target.node)) target.node.flow = text === "flow";
              }
            } else {
              await replace(target, candidate.node, yaml, this.work, operator === "=c");
            }
          }
        }
        return inputs.map(input => input.isDocumentRoot ? { ...input, node: input.document.doc.contents! } : input);
      }
      const output: Candidate[] = [];
      const groups = inputs.every(input => input.isDocumentRoot) ? [inputs] : inputs.map(input => [input]);
      for (const group of groups) {
        const readOnly = omitMissing || ["+", "==", "!="].includes(operator);
        const left = await next(expression.left, group, false, readOnly);
        if (!group.length && !left.length) continue;
        if (operator === "//") {
          for (const candidate of left.length ? left : [undefined]) {
            { const t = this.work.tick(); if (t) await t; }
            let values = candidate && truth(candidate.node, yaml) ? [candidate] : await next(expression.right, group, false);
            // Lookup on the RHS can turn the shared null LHS into a map.
            if (candidate && (truth(candidate.node, yaml) || !values.length)) values = [candidate];
            this.work.node(values.length);
            output.push(...values);
          }
          continue;
        }
        if (operator === "and" || operator === "or") {
          const emit = (result: boolean) => {
            this.work.node();
            const node = scalar(yaml, this.work, result);
            output.push({ node, isDerived: true, document: {
              doc: new yaml.Document(node), filename: "", fileIndex: 0, documentIndex: 0, format: "yaml",
            }, outputOrigin: { fileIndex: 0, documentIndex: 0 } });
          };
          if (!left.length && operator === "and") emit(false);
          else for (const first of left.length ? left : [undefined]) {
            const firstTruthy = first !== undefined && truth(first.node, yaml);
            if (operator === "and" ? !firstTruthy : firstTruthy) { emit(firstTruthy); continue; }
            const right = await next(expression.right, group, false, readOnly);
            if (!right.length) emit(false);
            for (const second of right) {
              { const t = this.work.tick(); if (t) await t; }
              emit(truth(second.node, yaml));
            }
          }
          continue;
        }
        const right = await next(expression.right, group, false, readOnly);
        if (group.length && operator === "+" && (!left.length || !right.length)) { output.push(...(left.length ? left : right)); continue; }
        if (["==", "!=", "<", "<=", ">", ">="].includes(operator) && (!left.length || !right.length)) {
          const bothEmpty = !left.length && !right.length;
          const candidates = left.length ? left : right.length ? right : group.slice(0, 1);
          for (const candidate of candidates) {
            const equal = bothEmpty || nodeTag(candidate.node, yaml) === "!!null";
            const result = operator === "==" ? equal : operator === "!=" ? !equal : bothEmpty && (operator === "<=" || operator === ">=");
            const node = scalar(yaml, this.work, result);
            if (bothEmpty || !candidate.ancestry) {
              this.work.node();
              output.push({node, isDerived: true, document: {
                doc: new yaml.Document(node), filename: "", fileIndex: 0, documentIndex: 0, format: "yaml",
              }, outputOrigin: {fileIndex: 0, documentIndex: 0}});
            } else output.push(this.child(node, candidate));
          }
          continue;
        }
        for (const first of left) for (const second of right) {
          const node = await this.binary(operator, first, second);
          const result = this.child(node, first);
          if (operator === "+" && node === second.node && yaml.isAlias(node)) result.document = second.document;
          if (["==", "!=", "<", "<=", ">", ">="].includes(operator) && !result.ancestry) {
            this.work.node();
            result.document = { doc: new yaml.Document(node), filename: "", fileIndex: 0, documentIndex: 0, format: "yaml" };
            result.outputOrigin = { fileIndex: 0, documentIndex: 0 };
          }
          // Null-left addition adopts a value, retaining its source path without key-node status.
          if (["+", "-", "*", "/", "%"].includes(operator) && first.keyNode !== undefined
            && !(operator === "+" && nodeTag(first.node, yaml) === "!!null")) {
            result.keyNode = first.keyNode;
            if (first.ancestry) result.ancestry = first.ancestry;
          }
          output.push(result);
        }
      }
      return output;
    }
    if (expression.kind !== "call") throw new MikeError("bad expression, please check expression syntax");
    if (expression.name === "omit") {
      // Native yq evaluates the whole argument stream, then shares its first result.
      const argument = (await next(expression.args[0]!, inputs, false))[0]?.node;
      const keys = yaml.isSeq(argument) ? argument.items as Node[] : [];
      if (yaml.isMap(argument)) for (const pair of argument.items) {
        { const t = this.work.tick(); if (t) await t; }
        this.work.node(2);
        keys.push(pair.key as Node, pair.value as Node);
      }
      if (!keys.length || inputs.some(input => !yaml.isCollection(input.node))) return inputs;
      const output: Candidate[] = [];
      for (const input of inputs) {
        const node = await cloneNode(input.node, yaml, this.work) as YAMLMap | YAMLSeq;
        const first = node.items[0];
        let kept = 0;
        for (let index = 0; index < node.items.length; index++) {
          { const t = this.work.tick(); if (t) await t; }
          const key = yaml.isMap(node) ? node.items[index]!.key as Node : scalar(yaml, this.work, index);
          let omitted = false;
          for (const requested of keys) {
            if (await this.sameKey(requested, key, 0)) { omitted = true; break; }
          }
          if (!omitted) node.items[kept++] = node.items[index]!;
        }
        node.items.length = kept;
        if (first && node.items[0] !== first && input.node === input.document.doc.contents && input.document.documentIndex === 0) {
          const leading = yaml.isPair(first) ? first.key : first;
          if (yaml.isNode(leading) && leading.commentBefore) node.commentBefore = leading.commentBefore;
        }
        output.push(this.child(node, input));
      }
      return output;
    }
    if (expression.name === "with") {
      const targets = await next(expression.args[0]!, inputs, true);
      for (const target of targets) await next(expression.args[1]!, [target], false);
      return inputs.map(input => input.isDocumentRoot ? { ...input, node: input.document.doc.contents! } : input);
    }
    if (expression.name === "with_dtf") {
      const [format] = await next(expression.args[0]!, inputs, false);
      if (!format || !yaml.isScalar(format.node) || typeof format.node.value !== "string") throw new MikeError("with_dtf requires a string format");
      const previous = this.#dateLayout;
      this.#dateLayout = format.node.value;
      try { return await next(expression.args[1]!); }
      finally { this.#dateLayout = previous; }
    }
    if (expression.name === "split_doc") return inputs.map(input => {
      this.work.document();
      const documentIndex = this.#splitDocument++;
      return { ...input, document: { ...input.document, documentIndex }, outputOrigin: { fileIndex: input.document.fileIndex, documentIndex } };
    });
    if (expression.name === "has") return this.has((await next(expression.args[0]!))[0], inputs);
    if (expression.name === "split" || expression.name === "join") return this.stringSeparator(expression.name, (await next(expression.args[0]!, inputs, false))[0], inputs);
    if (expression.name === "error") {
      const candidates = await next(expression.args[0]!);
      const first = candidates[0];
      if (!first) throw new MikeError("aborted");
      const candidate = dereference(first, yaml, this.work);
      throw new MikeError(this.work.emptyMapLiterals.has(candidate.node) ? "{}" : yaml.isScalar(candidate.node) ? scalarText(candidate.node, yaml) : "");
    }
    const spelling = (candidate: Candidate | undefined) => !candidate ? "" : this.work.emptyMapLiterals.has(candidate.node) ? "{}" : yaml.isAlias(candidate.node) ? candidate.node.source : yaml.isScalar(candidate.node) ? scalarText(candidate.node, yaml) : "";
    let regexPattern: Pattern | undefined;
    let regexOption = "";
    if (["match", "capture", "test", "sub"].includes(expression.name)) {
      if (expression.name !== "sub") {
        regexOption = spelling(expression.args[1] && (await next(expression.args[1], inputs, false))[0]);
        if (regexOption.includes("i")) throw new MikeError("'i' is not a valid option for match. To ignore case, use an expression like match(\"(?i)cat\")");
        const remaining = regexOption.split("g").join("");
        if (remaining) throw new MikeError(`unrecognised match params '${remaining}', please see docs at https://mikefarah.gitbook.io/yq/operators/string-operators`);
      }
      const source = spelling((await next(expression.args[0]!, inputs, false))[0]);
      if (expression.name === "sub") regexOption = spelling((await next(expression.args[1]!, inputs, false))[0]);
      try {
        regexPattern = new Pattern(source, true, false, "yq", "", { maxPatternInstructions: this.work.limits.maxSteps });
      } catch (error) {
        if (error instanceof ProgramError) throw new MikeError(error.message);
        throw error;
      }
    }
    const output: Candidate[] = [];
    for (const input of inputs) {
      const name = expression.name;
      if (name === "sort_keys") {
        for (const target of await next(expression.args[0]!, [input], false)) {
          if (!yaml.isMap(target.node)) continue;
          const node = target.node;
          const firstKey = node.items[0]?.key;
          const firstDocumentRoot = node === target.document.doc.contents && target.document.documentIndex === 0;
          if (!firstDocumentRoot && !node.flow && node.commentBefore && yaml.isNode(firstKey)) {
            firstKey.commentBefore = node.commentBefore + (firstKey.commentBefore ? `\n${firstKey.commentBefore}` : "");
            delete node.commentBefore;
          }
          if (firstDocumentRoot && this.work.headComments.has(node)
            && yaml.isNode(firstKey) && firstKey.commentBefore) {
            this.work.documentContentComments.set(target.document.doc, firstKey.commentBefore);
            delete firstKey.commentBefore;
          }
          const pairs = new Map<string, Pair>();
          const keys: { text: string; bytes: Uint8Array }[] = [];
          this.work.node(node.items.length * 2);
          for (const pair of node.items) {
            const text = yaml.isScalar(pair.key) ? scalarText(pair.key, yaml) : yaml.isAlias(pair.key) ? pair.key.source : "";
            { const t = this.work.tick(text.length + 1); if (t) await t; }
            pairs.set(text, pair);
            keys.push({ text, bytes: utf8Encoder.encode(text) });
          }
          // Native yq orders key text and repeats the last pair for duplicate text.
          for (let width = 1; width < keys.length; width *= 2) {
            for (let start = 0; start < keys.length; start += width * 2) {
              const end = Math.min(start + width * 2, keys.length);
              const middle = Math.min(start + width, end);
              const merged: typeof keys = [];
              this.work.node(end - start);
              let left = start, right = middle;
              while (left < middle || right < end) {
                const a = left < middle ? keys[left] : undefined;
                const b = right < end ? keys[right] : undefined;
                { const t = this.work.tick(1 + (a?.bytes.length ?? 0) + (b?.bytes.length ?? 0)); if (t) await t; }
                merged.push(!b || a && compareBytes(a.bytes, b.bytes) <= 0 ? keys[left++]! : keys[right++]!);
              }
              for (let index = 0; index < merged.length; index++) {
                { const t = this.work.tick(); if (t) await t; }
                keys[start + index] = merged[index]!;
              }
            }
          }
          node.items = keys.map(key => pairs.get(key.text)!);
          for (let slot = 0; slot < node.items.length; slot++) {
            const pair = node.items[slot]!;
            { const t = this.work.tick(); if (t) await t; }
            if (yaml.isNode(pair.value)) this.work.sourceParents.set(pair.value, { parent: node, slot, key: pair.key as Node });
          }
        }
        output.push(input);
        continue;
      }
      if (name === "explode") {
        const targets = await next(expression.args[0]!, [input], false, true);
        const expanded: Node[] = [];
        for (const target of targets) expanded.push(await this.explode(target));
        for (let index = 0; index < targets.length; index++) {
          const target = targets[index]!;
          await replace(target, expanded[index]!, yaml, this.work);
          if ("anchor" in target.node) delete target.node.anchor;
          if (target === input) input.node = target.node;
        }
        output.push(input.isDocumentRoot ? { ...input, node: input.document.doc.contents! } : input);
        continue;
      }
      if (name === "parent") {
        const argument = expression.args[0];
        const level = argument?.kind === "literal" && typeof argument.value === "bigint" ? argument.value : 1n;
        let candidate: Candidate | undefined = input;
        for (let remaining = level; remaining > 0n && candidate; remaining--) {
          { const t = this.work.tick(); if (t) await t; }
          candidate = candidate.ancestry?.parent;
        }
        if (candidate) output.push(candidate);
        continue;
      }
      if (name === "is_key") {
        output.push(this.child(scalar(yaml, this.work, input.keyNode === true), input));
        continue;
      }
      if (name === "key") {
        if (input.ancestry && input.keyNode === undefined) {
          const { key } = input.ancestry;
          const node = typeof key === "number" ? scalar(yaml, this.work, BigInt(key)) : await cloneNode(key, yaml, this.work);
          const parsed = typeof key !== "number" || input.ancestry.parsedKey === true;
          output.push({ ...this.child(node, input), ancestry: input.ancestry, keyNode: parsed });
        }
        continue;
      }
      if (name === "path") {
        this.work.node();
        const node = new yaml.YAMLSeq();
        let candidate = input;
        while (candidate.ancestry) {
          { const t = this.work.tick(); if (t) await t; }
          const { parent, key } = candidate.ancestry;
          if (candidate.keyNode === false) break;
          node.items.push(candidate.keyNode ? scalar(yaml, this.work, scalarText(candidate.node, yaml))
            : typeof key === "number" ? scalar(yaml, this.work, BigInt(key))
              : yaml.isScalar(key) ? scalar(yaml, this.work, nodeTag(key, yaml) === "!!int" ? key.value : scalarText(key, yaml)) : await cloneNode(key, yaml, this.work));
          candidate = parent;
        }
        node.items.reverse();
        output.push(this.child(node, input));
        continue;
      }
      if (name === "to_number") {
        const tag = nodeTag(input.node, yaml);
        if (tag === "!!int" || tag === "!!float") { output.push(input); continue; }
        const text = yaml.isScalar(input.node) ? scalarText(input.node, yaml) : undefined;
        let converted: bigint | number | undefined;
        let float = false;
        if (text !== undefined) {
          { const t = this.work.tick(text.length); if (t) await t; }
          try { converted = parseInteger(text); }
          catch {
            try { converted = parseScalarFloat(text); float = true; }
            catch { /* Report the native conversion diagnostic below. */ }
          }
        }
        if (converted === undefined) {
          const keys: (string | number)[] = [];
          let candidate = input;
          while (candidate.ancestry) {
            { const t = this.work.tick(); if (t) await t; }
            const { parent, key } = candidate.ancestry;
            keys.push(typeof key === "number" ? key : scalarText(key, yaml));
            candidate = parent;
          }
          const path = keys.reverse().map((key, index) => typeof key === "number" ? `[${key}]` : `${index ? "." : ""}${key}`).join("");
          throw new MikeError(`cannot convert node${text === undefined ? "" : ` value [${text}]`} at path ${path} of tag ${tag} to number`);
        }
        const node = scalar(yaml, this.work, converted, float);
        if (yaml.isScalar(node)) {
          node.source = text!;
          node.type = "PLAIN";
          node.tag = float ? "tag:yaml.org,2002:float" : "tag:yaml.org,2002:int";
          this.work.implicitTags.add(node);
        }
        output.push(this.child(node, input));
        continue;
      }
      if (name === "tostring") {
        let text = yaml.isScalar(input.node) ? scalarText(input.node, yaml)
          : await encodeNative(input, { format: "yaml", indent: Math.max(2, this.indent), unwrap: false, compactSequence: this.compactSequence }, yaml, this.work);
        if (!yaml.isScalar(input.node)) while (text.endsWith("\n")) text = text.slice(0, -1);
        const node = scalar(yaml, this.work, text);
        if (yaml.isScalar(node) && nodeTag(input.node, yaml) !== "!!str") node.type = "QUOTE_DOUBLE";
        output.push(this.child(node, input));
        continue;
      }
      if (["head_comment", "line_comment", "foot_comment", "anchor", "alias"].includes(name)) {
        const node = input.node;
        const text = name.endsWith("_comment") ? readComment(input, name, yaml, this.work)
          : name === "anchor" ? "anchor" in node ? node.anchor ?? "" : ""
          : yaml.isAlias(node) ? node.source : yaml.isScalar(node) ? scalarText(node, yaml) : "";
        const candidate = this.child(scalar(yaml, this.work, text), input);
        if (name === "head_comment" && input.isDocumentRoot) candidate.outputOrigin = { fileIndex: 0, documentIndex: 0 };
        output.push(candidate);
        continue;
      }
      if (name === "contains") {
        for (const argument of await next(expression.args[0]!, [input], false)) {
          output.push(this.child(scalar(yaml, this.work, await this.contains(input, argument)), input));
        }
        continue;
      }
      if (name === "length") {
        let length = yaml.isCollection(input.node) ? input.node.items.length : 0;
        if (yaml.isScalar(input.node) && nodeTag(input.node, yaml) !== "!!null") {
          const text = scalarText(input.node, yaml);
          { const t = this.work.tick(text.length); if (t) await t; }
          length = utf8ByteLength(text);
        }
        output.push(this.child(scalar(yaml, this.work, BigInt(length)), input));
        continue;
      }
      const base = dereference(input, yaml, this.work);
      if (name === "envsubst") {
        if (!yaml.isScalar(base.node) || typeof base.node.value !== "string") throw new MikeError("envsubst requires a string");
        const options = expression.args.map(arg => arg.kind === "literal" ? String(arg.value) : "");
        output.push(this.child(scalar(yaml, this.work, await envsubst(base.node.value, options, this.work)), input));
        continue;
      }
      if (["now", "from_unix", "to_unix", "tz", "format_datetime"].includes(name)) {
        const text = yaml.isScalar(base.node) ? scalarText(base.node, yaml) : "";
        const argument = expression.args[0] ? (await next(expression.args[0], [input], false))[0] : undefined;
        const format = argument && yaml.isScalar(argument.node) ? String(argument.node.value) : "";
        { const t = this.work.tick(text.length + format.length + (this.#dateLayout?.length ?? 0)); if (t) await t; }
        let date;
        if (name === "now") date = { date: new Date(), offset: 0, zone: "UTC", fraction: "" };
        else if (name === "from_unix") {
          if (nodeTag(base.node, yaml) !== "!!int") throw new MikeError("from_unix requires an integer");
          const milliseconds = Number(text) * 1000;
          if (!Number.isSafeInteger(milliseconds) || !Number.isFinite(new Date(milliseconds).getTime())) throw new MikeError("unix time out of range");
          date = { date: new Date(milliseconds), offset: 0, zone: "UTC", fraction: "" };
        } else date = parseDateTime(text, this.#dateLayout);
        if (name === "to_unix") output.push(this.child(scalar(yaml, this.work, BigInt(Math.floor(date.date.getTime() / 1000))), input));
        else {
          if (name === "tz") date = inTimezone(date, format);
          const text = formatDateTime(date, name === "format_datetime" ? format : this.#dateLayout ?? rfc3339);
          const node = scalar(yaml, this.work, text);
          if (isTimestamp(text)) { node.tag = "tag:yaml.org,2002:timestamp"; this.work.implicitTags.add(node); }
          output.push(this.child(node, input));
        }
        continue;
      }
      if (name === "pivot") {
        if (!yaml.isSeq(base.node)) throw new MikeError("pivot requires an array of arrays or maps");
        const rows = await next({ kind: "iterate" }, [base], false);
        const first = rows[0] && dereference(rows[0], yaml, this.work);
        const maps = first && yaml.isMap(first.node);
        this.work.node();
        const result = maps ? new yaml.YAMLMap() : new yaml.YAMLSeq();
        const columns = new Map<string, { key: Node; values: Map<number, Node> }>();
        for (let row = 0; row < rows.length; row++) {
          const candidate = dereference(rows[row]!, yaml, this.work);
          if (maps ? !yaml.isMap(candidate.node) : !yaml.isSeq(candidate.node)) throw new MikeError("pivot requires arrays or maps of the same kind");
          for (const member of await next({ kind: "iterate" }, [candidate], false)) {
            { const t = this.work.tick(); if (t) await t; }
            const key = member.ancestry!.key;
            const keyNode = typeof key === "number" ? scalar(yaml, this.work, BigInt(key)) : key;
            const spelling = scalarText(keyNode, yaml);
            let column = columns.get(spelling);
            if (!column) { this.work.node(); column = { key: keyNode, values: new Map() }; columns.set(spelling, column); }
            column.values.set(row, member.node);
          }
        }
        for (const column of columns.values()) {
          this.work.node();
          const values = new yaml.YAMLSeq();
          for (let row = 0; row < rows.length; row++) {
            { const t = this.work.tick(); if (t) await t; }
            const member = column.values.get(row);
            values.items.push(member ? await cloneNode(member, yaml, this.work) : scalar(yaml, this.work, null));
          }
          if (yaml.isMap(result)) result.items.push(new yaml.Pair(await cloneNode(column.key, yaml, this.work), values));
          else result.items.push(values);
        }
        output.push(this.child(result, input)); continue;
      }
      if (name.startsWith("load")) {
        for (const filename of await next(expression.args[0]!, [input], false)) {
          const node = dereference(filename, yaml, this.work).node;
          if (!yaml.isScalar(node) || typeof node.value !== "string") throw new MikeError("load requires a string filename");
          const path = node.value;
          if (path.includes("\0")) throw new MikeError("path contains NUL");
          const bytes = await this.work.readFile(path.startsWith("/") ? path : `${this.work.context.cwd}/${path}`);
          let text: string;
          try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
          catch { throw new MikeError(`bad file '${path}': invalid UTF-8`); }
          if (name === "load_str") output.push(this.child(scalar(yaml, this.work, text), input));
          else await decodeFormat(text, path, input.document.fileIndex, name === "load" ? "yaml" : name.slice(5) as MikeFormat, yaml, this.work, async document => {
            output.push({ ...this.child(document.doc.contents!, input), document: { ...input.document, doc: document.doc } });
          }, this.xml);
        }
        continue;
      }
      if (name.startsWith("from_") && name !== "from_entries" || ["@base64d", "@urid"].includes(name)) {
        if (!yaml.isScalar(base.node) || typeof base.node.value !== "string") throw new MikeError(`cannot decode ${nodeTag(base.node, yaml)}, can only decode strings`);
        const format = name === "@base64d" ? "base64" : name === "@urid" ? "uri" : name.slice(5) as MikeFormat;
        await decodeFormat(base.node.value, input.document.filename, input.document.fileIndex, format, yaml, this.work, async document => {
          output.push({ ...this.child(document.doc.contents!, input), document: { ...input.document, doc: document.doc } });
        }, this.xml);
        continue;
      }
      if (["to_yaml", "@yaml", "to_xml", "@xml", "to_props", "@props", "to_csv", "@csv", "to_tsv", "@tsv", "@base64", "@uri", "@sh"].includes(name)) {
        const format = name.startsWith("@") ? name.slice(1) : name.slice(3);
        const argument = expression.args[0];
        const indent = argument?.kind === "literal" ? Number(argument.value) : name === "@xml" ? 0 : 2;
        let text: string;
        if (format === "yaml") text = await encodeNative(input, { format, indent, unwrap: false, compactSequence: false }, yaml, this.work);
        else if (format === "sh") {
          if (!yaml.isScalar(base.node)) throw new MikeError("@sh requires a scalar");
          const source = scalarText(base.node, yaml);
          const parts: string[] = [];
          let quoted = false;
          for (const char of source) {
            { const t = this.work.tick(); if (t) await t; }
            const safe = char >= "a" && char <= "z" || char >= "A" && char <= "Z" || char >= "0" && char <= "9" || "_@%+=:,./-".includes(char);
            if (char === "'" && quoted) { parts.push("'"); quoted = false; }
            if (!safe && char !== "'" && !quoted) { parts.push("'"); quoted = true; }
            parts.push(char === "'" ? "\\'" : char);
          }
          if (quoted) parts.push("'");
          text = parts.join("");
        } else text = await encodeFormat(base, format as MikeFormat, yaml, this.work, indent, this.xml);
        if ((format === "csv" || format === "tsv") && text.endsWith("\n")) text = text.slice(0, -1);
        output.push(this.child(scalar(yaml, this.work, text), input)); continue;
      }
      if (name === "any" || name === "all" || name === "any_c" || name === "all_c") {
        const all = name === "all" || name === "all_c";
        if (!yaml.isSeq(base.node)) throw new MikeError(`${all ? "all" : "any"} only supports arrays, was ${nodeTag(base.node, yaml)}`);
        let result = all;
        for (let slot = 0; slot < base.node.items.length; slot++) {
          { const t = this.work.tick(); if (t) await t; }
          const member = this.child(base.node.items[slot] as Node, base, base.node, slot);
          const candidate = expression.args[0] ? (await next(expression.args[0], [member], false))[0] : member;
          if (candidate && truth(candidate.node, yaml) !== all) {
            result = !all;
            break;
          }
        }
        output.push(this.child(scalar(yaml, this.work, result), input));
        continue;
      }
      if (name === "sort" || name === "sort_by") {
        const node = await this.sort(base, expression.args[0] ?? { kind: "identity" }, depth, variables);
        await copyDocumentFootComment(base, node, yaml, this.work);
        output.push(this.child(node, input)); continue;
      }
      if (name === "unique" || name === "unique_by" || name === "group_by") {
        if (!yaml.isSeq(base.node)) throw new MikeError(`only arrays are supported for ${name === "group_by" ? "group by" : "unique"}`);
        const node = name === "group_by" ? new yaml.YAMLSeq() : await cloneNode(base.node, yaml, this.work, true) as YAMLSeq;
        if (name === "group_by") this.work.node();
        node.items = [];
        const groups = new Map<string, YAMLSeq>();
        for (let index = 0; index < base.node.items.length; index++) {
          { const t = this.work.tick(); if (t) await t; }
          const member = this.child(base.node.items[index] as Node, base, base.node, index);
          const selected = (await next(expression.args[0] ?? { kind: "identity" }, [member], false))[0];
          const key = !selected ? "null" : yaml.isScalar(selected.node) ? scalarText(selected.node, yaml)
            : name === "group_by" ? ""
            : await encodeNative(selected, { format: "yaml", indent: 0, unwrap: true, compactSequence: false }, yaml, this.work);
          { const t = this.work.tick(key.length); if (t) await t; }
          let group = groups.get(key);
          if (!group) {
            this.work.node();
            group = name === "group_by" ? new yaml.YAMLSeq() : node;
            groups.set(key, group);
            if (name === "group_by") node.items.push(group);
          } else if (name !== "group_by") continue;
          group.items.push(await cloneNode(member.node, yaml, this.work));
        }
        if (name !== "group_by") await copyDocumentFootComment(base, node, yaml, this.work);
        output.push(this.child(node, input)); continue;
      }
      if (name === "flatten") {
        if (!yaml.isSeq(base.node)) throw new MikeError("only arrays are supported for flatten");
        const node = await cloneNode(base.node, yaml, this.work) as YAMLSeq;
        const argument = expression.args[0];
        const levels = argument?.kind === "literal" ? Number(argument.value) : Infinity;
        const pending = [{ node, index: 0 }];
        const members: Node[] = [];
        while (pending.length) {
          this.work.depth(depth + pending.length);
          { const t = this.work.tick(); if (t) await t; }
          const frame = pending[pending.length - 1]!;
          if (frame.index === frame.node.items.length) { pending.pop(); continue; }
          const member = frame.node.items[frame.index++] as Node;
          this.work.node();
          if (yaml.isSeq(member) && pending.length <= levels) pending.push({ node: member, index: 0 });
          else members.push(member);
        }
        node.items = members;
        output.push(this.child(node, input)); continue;
      }
      if (name === "min" || name === "max") {
        const members = await next({ kind: "iterate" }, [base], false);
        let selected = members[0];
        for (let index = 1; index < members.length; index++) {
          { const t = this.work.tick(); if (t) await t; }
          const member = dereference(members[index]!, yaml, this.work);
          const previous = dereference(selected!, yaml, this.work);
          if (yaml.isMap(member.node)) throw new MikeError("maps not yet supported for comparison");
          if (yaml.isSeq(member.node)) throw new MikeError("arrays not yet supported for comparison");
          const left = value(member.node, yaml), right = value(previous.node, yaml);
          if (left === null || right === null) continue;
          let better: boolean;
          if (typeof left === "string" && typeof right === "string") {
            { const t = this.work.tick(left.length + right.length); if (t) await t; }
            const compared = compareBytes(utf8Encoder.encode(left), utf8Encoder.encode(right));
            better = name === "min" ? compared < 0 : compared > 0;
          } else if ((typeof left === "number" || typeof left === "bigint") && (typeof right === "number" || typeof right === "bigint")) {
            better = name === "min" ? left < right : left > right;
          } else throw new MikeError(`${nodeTag(member.node, yaml)} not yet supported for comparison`);
          if (better) selected = members[index];
        }
        if (selected) output.push(selected);
        continue;
      }
      if (name === "reverse") {
        if (!yaml.isSeq(base.node)) throw new MikeError(`cannot reverse ${nodeTag(base.node, yaml)}, can only reverse arrays`);
        const node = await cloneNode(base.node, yaml, this.work) as YAMLSeq;
        { const t = this.work.tick(node.items.length); if (t) await t; }
        node.items.reverse();
        await copyDocumentFootComment(base, node, yaml, this.work);
        output.push(this.child(node, input)); continue;
      }
      if (name === "to_entries" || name === "from_entries") {
        if (name === "to_entries" && nodeTag(base.node, yaml) === "!!null") continue;
        output.push(name === "to_entries" ? await this.toEntries(input) : this.child(await this.fromEntries(base), input)); continue;
      }
      if (name === "with_entries") {
        if (nodeTag(base.node, yaml) === "!!null") continue;
        const entries = await this.toEntries(input);
        const transformed = new yaml.YAMLSeq(); this.work.node();
        if (entries.node.commentBefore !== undefined) transformed.commentBefore = entries.node.commentBefore;
        if (entries.node.comment !== undefined) transformed.comment = entries.node.comment;
        for (const entry of await next({ kind: "iterate" }, [entries], false)) {
          for (const candidate of await next(expression.args[0]!, [entry], false)) transformed.items.push(await cloneNode(candidate.node, yaml, this.work));
        }
        const node = await this.fromEntries(this.child(transformed, input));
        const candidate = this.child(node, input);
        // Collecting the transformed entries creates a new root, even for nested input.
        candidate.document = { ...input.document, filename: "", fileIndex: 0, documentIndex: 0 };
        candidate.outputOrigin = { fileIndex: 0, documentIndex: 0 };
        delete candidate.ancestry;
        output.push(candidate);
        continue;
      }
      if (name === "pick") {
        if (yaml.isAlias(input.node)) throw new MikeError("cannot pick indices from type  (alias)");
        if (!yaml.isCollection(base.node)) throw new MikeError("pick only supports maps and arrays");
        for (const selected of await next(expression.args[0]!, [input], false)) {
          const keys = dereference(selected, yaml, this.work);
          if (!yaml.isSeq(keys.node)) throw new MikeError("pick expects an array of keys");
          const node = await cloneNode(base.node, yaml, this.work, true) as YAMLMap | YAMLSeq;
          node.items = [];
          for (const key of keys.node.items) {
            { const t = this.work.tick(); if (t) await t; }
            if (yaml.isMap(base.node) && yaml.isMap(node)) {
              for (const pair of base.node.items) {
                { const t = this.work.tick(); if (t) await t; }
                if (await this.sameKey(pair.key as Node, key as Node, 0)) {
                  node.items.push(new yaml.Pair(await cloneNode(pair.key as Node, yaml, this.work), await cloneNode(pair.value as Node, yaml, this.work)));
                  break;
                }
              }
            } else if (yaml.isSeq(base.node) && yaml.isSeq(node)) {
              const text = scalarText(key as Node, yaml);
              let index: number;
              try { index = Number(parseInteger(text)); }
              catch { throw new MikeError(`cannot index array with ${text}`); }
              if (Number.isSafeInteger(index) && index >= 0 && index < base.node.items.length) node.items.push(await cloneNode(base.node.items[index] as Node, yaml, this.work));
            }
          }
          const candidate = this.child(node, input);
          if (input.node === input.document.doc.contents) {
            const doc = new yaml.Document<Node>(node);
            doc.directives = input.document.doc.directives?.clone();
            doc.commentBefore = input.document.doc.commentBefore;
            doc.comment = input.document.doc.comment;
            candidate.document = { ...input.document, doc };
          }
          output.push(candidate);
        }
        continue;
      }
      if (name === "trim") {
        const text = yaml.isAlias(input.node) ? input.node.source : yaml.isScalar(input.node) ? scalarText(input.node, yaml) : "";
        if (await this.stringTag(input.node, text) !== "!!str") throw new MikeError(`cannot trim ${nodeTag(input.node, yaml)}, can only operate on strings. `);
        { const t = this.work.tick(text.length); if (t) await t; }
        const trimmed = text.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, "");
        const node = yaml.isAlias(input.node) ? scalar(yaml, this.work, trimmed) : await cloneNode(input.node, yaml, this.work);
        if (yaml.isScalar(node)) { node.value = trimmed; node.source = trimmed; }
        output.push(this.child(node, input)); continue;
      }
      if (name === "upcase" || name === "downcase") {
        const text = yaml.isAlias(input.node) ? input.node.source : yaml.isScalar(input.node) ? scalarText(input.node, yaml) : "";
        if (await this.stringTag(input.node, text) !== "!!str") throw new MikeError(`cannot change case with ${nodeTag(input.node, yaml)}, can only operate on strings. `);
        { const t = this.work.tick(text.length); if (t) await t; }
        const characters: string[] = [];
        for (const character of text) {
          { const t = this.work.tick(character.length); if (t) await t; }
          let converted = name === "upcase" ? character.toUpperCase() : character === "İ" ? "i" : character.toLowerCase();
          if (name === "upcase") {
            // Greek iota subscripts have simple uppercase mappings even though
            // JavaScript's full mappings expand them into multiple characters.
            const code = character.codePointAt(0)!;
            if ((code >= 0x1f80 && code <= 0x1f87) || (code >= 0x1f90 && code <= 0x1f97) || (code >= 0x1fa0 && code <= 0x1fa7)) {
              converted = String.fromCodePoint(code + 8);
            } else if (code === 0x1fb3 || code === 0x1fc3 || code === 0x1ff3) {
              converted = String.fromCodePoint(code + 9);
            }
          }
          characters.push([...converted].length === 1 ? converted : character);
        }
        const upper = characters.join("");
        const node = yaml.isAlias(input.node) ? scalar(yaml, this.work, upper) : await cloneNode(input.node, yaml, this.work);
        if (utf8ByteLength(upper) > this.work.limits.maxScalarBytes) throw new MikeError("yq limit exceeded: maxScalarBytes");
        if (yaml.isScalar(node)) { node.value = upper; node.source = upper; }
        output.push(this.child(node, input)); continue;
      }
      if (name === "select") { if (!expression.args[0]) throw new MikeError("bad expression, please check expression syntax"); if ((await next(expression.args[0], [input], false)).some(candidate => truth(candidate.node, yaml))) output.push(input); continue; }
      if (name === "map_values") {
        if (yaml.isScalar(base.node) && nodeTag(base.node, yaml) === "!!null") {
          this.work.node();
          await replace(base, new yaml.YAMLSeq(), yaml, this.work);
        }
        const members = await next({ kind: "iterate" }, [input], false);
        // Evaluate every child against the original parent, then apply the first
        // result backwards so filtering cannot shift later sequence positions.
        const replacements: (Candidate | undefined)[] = [];
        for (const member of members) replacements.push((await next(expression.args[0]!, [member], false))[0]);
        for (let index = members.length - 1; index >= 0; index--) {
          { const t = this.work.tick(); if (t) await t; }
          const member = members[index]!;
          const replacement = replacements[index];
          if (replacement) {
            if (yaml.isScalar(member.node) && member.node.tag && !member.node.tag.startsWith("tag:yaml.org,2002:")
              && await this.stringTag(member.node, scalarText(member.node, yaml)) !== (yaml.isScalar(replacement.node)
                ? await this.stringTag(replacement.node, scalarText(replacement.node, yaml)) : nodeTag(replacement.node, yaml))) {
              member.node.type = "PLAIN";
            }
            await replace(member, replacement.node, yaml, this.work);
          }
          else if (yaml.isCollection(input.node) && member.parent === input.node && member.slot !== undefined) {
            input.node.items.splice(member.slot, 1);
          }
        }
        output.push(input); continue;
      }
      if (name === "map") {
        const members = await next({ kind: "iterate" }, [input], false);
        const node = new yaml.YAMLSeq(); this.work.node();
        if (yaml.isCollection(base.node) && base.node.flow) node.flow = true;
        for (const member of members) for (const result of await next(expression.args[0]!, [member], false)) node.items.push(await cloneNode(result.node, yaml, this.work));
        const result = this.child(node, input);
        delete result.ancestry;
        output.push(result); continue;
      }
      if (name === "del") {
        const slots = new Map<YAMLMap | YAMLSeq, Set<number>>();
        for (const candidate of await next(expression.args[0]!, [input], false)) {
          { const t = this.work.tick(); if (t) await t; }
          if (!candidate.parent || candidate.slot === undefined) continue;
          let selected = slots.get(candidate.parent);
          if (!selected) { selected = new Set(); slots.set(candidate.parent, selected); }
          selected.add(candidate.slot);
        }
        for (const [parent, selected] of slots) {
          if (yaml.isMap(parent)) {
            await detachMapFootComments(parent, input.document, yaml, this.work);
            // Native deletion compares key text, ignoring scalar types and tags.
            const keys = new Set<string>();
            for (const slot of selected) {
              const key = parent.items[slot]!.key as Node;
              const text = yaml.isScalar(key) ? scalarText(key, yaml) : yaml.isAlias(key) ? key.source : "";
              { const t = this.work.tick(text.length + 1); if (t) await t; }
              keys.add(text);
            }
            let kept = 0;
            for (const pair of parent.items) {
              const key = pair.key as Node;
              const text = yaml.isScalar(key) ? scalarText(key, yaml) : yaml.isAlias(key) ? key.source : "";
              { const t = this.work.tick(text.length + 1); if (t) await t; }
              if (!keys.has(text)) parent.items[kept++] = pair;
            }
            parent.items.length = kept;
          } else for (const slot of [...selected].sort((left, right) => right - left)) {
            { const t = this.work.tick(); if (t) await t; }
            parent.items.splice(slot, 1);
          }
        }
        output.push(input); continue;
      }
      if (name === "to_json" || name === "@json") {
        const argument = expression.args[0];
        const indent = name === "@json" ? 0 : argument?.kind === "literal" ? Number(argument.value) : 2;
        let text = await encodeNative({ ...input, node: await this.explode(input) }, { format: "json", indent, unwrap: false, compactSequence: false }, yaml, this.work);
        if (indent === 0) text = text.slice(0, -1);
        output.push(this.child(scalar(yaml, this.work, text), input));
        continue;
      }
      if (name === "env" || name === "strenv") {
        const key = expression.args[0];
        if (key?.kind !== "literal") throw new MikeError("bad expression, please check expression syntax");
        const text = this.work.context.env[String(key.value)] ?? "";
        if (name === "strenv") output.push(this.child(scalar(yaml, this.work, text), input));
        else {
          if (!text) throw new MikeError(`value for env variable '${String(key.value)}' not provided in env()`);
          const [document] = await decodeDocuments(text, "<env>", 0, "yaml", yaml, this.work, undefined, true);
          output.push({ ...this.child(document!.doc.contents!, input), document: { ...input.document, doc: document!.doc } });
        }
        continue;
      }
      let result: unknown;
      if (name === "match" || name === "capture" || name === "test") {
        const text = yaml.isAlias(input.node) ? input.node.source : yaml.isScalar(input.node) ? scalarText(input.node, yaml) : "";
        if (await this.stringTag(input.node, text) !== "!!str") throw new MikeError(`cannot match with ${nodeTag(input.node, yaml)}, can only match strings. Hint: Most often you'll want to use '|=' over '=' for this operation`);
        const params = regexOption;
        const budget = new Budget({ ...this.work.context, signal: this.work.signal }, { maxSteps: this.work.limits.maxSteps });
        try {
          const pattern = regexPattern!;
          if (name === "test") {
            const matched = await pattern.find(text, budget, 0);
            output.push(this.child(scalar(yaml, this.work, matched !== undefined), input));
            continue;
          }
          const names = pattern.captureNames;
          let cursor = 0, previousEnd = -1, byteCursor = 0, byteOffset = 0;
          while (cursor <= text.length) {
            const matched = await pattern.find(text, budget, cursor);
            if (!matched) break;
            if (matched.start !== matched.end || matched.start !== previousEnd) {
              budget.step(matched.start - byteCursor + 1);
              byteOffset += utf8ByteLength(text.slice(byteCursor, matched.start));
              byteCursor = matched.start;
              const node = new yaml.YAMLMap(); this.work.node();
              const captures = new yaml.YAMLSeq(); this.work.node();
              for (let group = name === "capture" ? 1 : 0; group <= pattern.groupCount; group++) {
                budget.step();
                const captured = matched.groups[group] ?? null;
                const groupName = names.get(group) ?? "";
                if (name === "capture") {
                  node.items.push(new yaml.Pair(scalar(yaml, this.work, groupName), scalar(yaml, this.work, captured)));
                  continue;
                }
                const start = group === 0 ? matched.start : matched.captureOffsets?.[group * 2];
                budget.step((captured?.length ?? 0) + (start === undefined ? 0 : start - matched.start));
                const offset = start === undefined ? -1 : byteOffset + utf8ByteLength(text.slice(matched.start, start));
                const entry = group === 0 ? node : new yaml.YAMLMap();
                if (group !== 0) this.work.node();
                for (const [key, field] of [["string", captured], ["offset", offset], ["length", utf8ByteLength(captured ?? "")]] as const) {
                  entry.items.push(new yaml.Pair(scalar(yaml, this.work, key), scalar(yaml, this.work, field)));
                }
                if (groupName) entry.items.push(new yaml.Pair(scalar(yaml, this.work, "name"), scalar(yaml, this.work, groupName)));
                if (group !== 0) captures.items.push(entry);
              }
              if (name === "match") node.items.push(new yaml.Pair(scalar(yaml, this.work, "captures"), captures));
              output.push(this.child(node, input));
              if (!params.includes("g")) break;
            }
            previousEnd = matched.end;
            cursor = matched.end > matched.start ? matched.end : matched.end + ((text.codePointAt(matched.end) ?? 0) > 0xffff ? 2 : 1);
            await budget.checkpoint();
          }
        } catch (error) {
          this.work.assertOpen();
          if (error instanceof ProgramError) throw new MikeError(error.message);
          throw error;
        } finally { const tick = this.work.tick(budget.stepsUsed); if (tick) await tick; }
        continue;
      }
      if (name === "sub") {
        const source = yaml.isAlias(input.node) ? input.node.source : yaml.isScalar(input.node) ? scalarText(input.node, yaml) : "";
        if (await this.stringTag(input.node, source) !== "!!str") throw new MikeError(`cannot substitute with ${nodeTag(input.node, yaml)}, can only substitute strings. Hint: Most often you'll want to use '|=' over '=' for this operation`);
        const text = await this.substitute(source,
          regexPattern!, regexOption);
        const node = yaml.isAlias(input.node) ? scalar(yaml, this.work, text) : await cloneNode(input.node, yaml, this.work);
        if (yaml.isScalar(node)) { node.value = text; node.source = text; }
        output.push(this.child(node, input));
        continue;
      }
      if (name === "tag" || name === "type") result = nodeTag(input.node, yaml);
      else if (name === "kind") result = yaml.isAlias(input.node) ? "alias" : yaml.isMap(input.node) ? "map" : yaml.isSeq(input.node) ? "seq" : "scalar";
      else if (name === "documentIndex" || name === "document_index" || name === "di") result = BigInt(input.document.documentIndex);
      else if (name === "fileIndex" || name === "file_index" || name === "fi") result = BigInt(input.document.fileIndex);
      else if (name === "filename") result = input.document.filename;
      else if (name === "not") result = !truth(input.node, yaml);
      else if (name === "keys") {
        if (!yaml.isMap(base.node) && !yaml.isSeq(base.node)) {
          throw new MikeError(`cannot get keys of ${nodeTag(base.node, yaml)}, keys only works for maps and arrays`);
        }
        const node = new yaml.YAMLSeq(); this.work.node();
        if (yaml.isMap(base.node)) for (const pair of base.node.items) {
          const key = await cloneNode(pair.key as Node, yaml, this.work);
          delete key.commentBefore;
          node.items.push(key);
        }
        else if (yaml.isSeq(base.node)) base.node.items.forEach((_, index) => node.items.push(scalar(yaml, this.work, BigInt(index))));
        const candidate = this.child(node, input);
        if (input.isDocumentRoot) candidate.outputOrigin = { fileIndex: 0, documentIndex: 0 };
        output.push(candidate); continue;
      } else if (name === "style") {
        result = yaml.isScalar(input.node) ? input.node.type === "QUOTE_SINGLE" ? "single" : input.node.type === "QUOTE_DOUBLE" ? "double" : input.node.type === "BLOCK_FOLDED" ? "folded" : input.node.type === "BLOCK_LITERAL" ? "literal" : "" : yaml.isCollection(input.node) && input.node.flow ? "flow" : "";
        if (input.node.tag && !this.work.implicitTags.has(input.node)) result = result ? "<unknown>" : "tagged";
      }
      const candidate = this.child(scalar(yaml, this.work, result), input);
      if ((input.isDocumentRoot && ["tag", "type", "style"].includes(name))
        || ["documentIndex", "document_index", "di", "fileIndex", "file_index", "fi", "filename"].includes(name)) candidate.outputOrigin = { fileIndex: 0, documentIndex: 0 };
      output.push(candidate);
    }
    return output;
  }
}
