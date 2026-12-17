import type { Node } from "yaml";
import { utf8ByteLength } from "safe-bash-query-engine/bytes";
import { dereference, nodeTag, type Candidate, type YamlModule } from "./nodes.js";
import { encodeNative } from "./native-encoder.js";
import { MikeError, type NativeWork } from "./native-work.js";

export async function encodeConfig(candidate: Candidate, format: "hcl" | "kyaml", yaml: YamlModule, work: NativeWork, indent: number): Promise<string> {
  const chunks: string[] = [];
  let size = 0;
  const append = (text: string) => {
    const bytes = utf8ByteLength(text);
    if (bytes > work.limits.maxOutputBytes - size) throw new MikeError("yq limit exceeded: maxOutputBytes");
    size += bytes; chunks.push(text);
  };
  const bare = (key: string) => key.length > 0 && Array.from(key).every((char, index) => char >= "a" && char <= "z" || char >= "A" && char <= "Z" || char === "_" || index > 0 && (char >= "0" && char <= "9" || char === "-"));
  const resolve = (node: Node) => dereference({ ...candidate, node }, yaml, work).node;
  const keyText = (node: unknown): string => {
    if (!yaml.isScalar(node)) throw new MikeError(`${format} requires scalar mapping keys`);
    return String(node.value);
  };
  const comment = (text: string | null | undefined, depth: number) => {
    if (text) for (const line of text.split("\n")) append(" ".repeat(depth * indent) + "#" + line + "\n");
  };
  const write = async (raw: Node, depth: number): Promise<void> => {
    { const t = work.tick(); if (t) await t; } work.depth(depth);
    const node = resolve(raw);
    if (yaml.isScalar(node)) {
      if (format === "hcl" && nodeTag(node, yaml) === "!!str" && (!node.type || node.type === "PLAIN")) append(String(node.value));
      else append((await encodeNative({ ...candidate, node }, { format: "json", indent: 0, unwrap: false, compactSequence: false }, yaml, work)).trimEnd());
      return;
    }
    if (!yaml.isMap(node) && !yaml.isSeq(node)) throw new MikeError(`invalid ${format} node`);
    const array = yaml.isSeq(node);
    append(array ? "[" : "{");
    if (format === "kyaml" && node.items.length) append("\n");
    for (let index = 0; index < node.items.length; index++) {
      const entry = node.items[index]!;
      const child = (yaml.isPair(entry) ? entry.value : entry) as Node;
      if (format === "kyaml") {
        const head = yaml.isPair(entry) && yaml.isNode(entry.key) ? work.headComments.get(entry.key) : work.headComments.get(child);
        if (head) comment(" " + head.split("\n").join("\n "), depth + 1);
        append(" ".repeat((depth + 1) * indent));
      } else if (index) append(", ");
      if (yaml.isPair(entry)) {
        const key = keyText(entry.key);
        append((bare(key) ? key : JSON.stringify(key)) + (format === "kyaml" ? ": " : " = "));
      }
      await write(child, depth + 1);
      if (format === "kyaml") {
        append(",");
        if (child.comment) append(" #" + child.comment.split("\n")[0]);
        append("\n");
      }
    }
    if (format === "kyaml" && node.items.length) append(" ".repeat(depth * indent));
    append(array ? "]" : "}");
  };
  const body = async (raw: Node, depth: number): Promise<void> => {
    work.depth(depth);
    const node = resolve(raw);
    if (!yaml.isMap(node)) throw new MikeError("HCL encoding requires a map");
    for (const pair of node.items) {
      { const t = work.tick(); if (t) await t; }
      const key = keyText(pair.key);
      if (!bare(key)) throw new MikeError("invalid HCL attribute name");
      if (yaml.isNode(pair.key)) comment(pair.key.commentBefore, depth);
      let child = resolve(pair.value as Node);
      append(" ".repeat(depth * indent) + key);
      if (yaml.isMap(child) && !child.flow) {
        let labelDepth = depth;
        while (yaml.isMap(child) && child.items.length === 1 && yaml.isMap(child.items[0]!.value)) {
          work.depth(++labelDepth);
          append(" " + JSON.stringify(keyText(child.items[0]!.key)));
          child = resolve(child.items[0]!.value as Node);
        }
        append(" {\n"); await body(child, depth + 1); append(" ".repeat(depth * indent) + "}\n");
      } else {
        append(" = "); await write(child, depth + 1);
        if (child.comment) append(" #" + child.comment.split("\n")[0]);
        append("\n");
      }
    }
  };
  const node = resolve(candidate.node);
  const head = work.headComments.get(node);
  if (head) comment(" " + head.split("\n").join("\n "), 0);
  else comment(node.commentBefore, 0);
  if (format === "kyaml") { await write(node, 0); append("\n"); }
  else if (yaml.isScalar(node)) append(String(node.value ?? "") + "\n");
  else await body(node, 0);
  return chunks.join("");
}
