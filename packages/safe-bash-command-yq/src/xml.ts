import { parseXmlSteps, type XmlContent, type XmlName } from "@poe-code/safe-fs/core";
import type { Node, Scalar } from "yaml";
import { utf8ByteLength } from "safe-bash-query-engine/bytes";
import { MikeError, type NativeWork } from "./native-work.js";
import type { YamlModule } from "./nodes.js";

export const xmlDefaults = {
  xmlAttributePrefix: "+@", xmlContentName: "+content", xmlProcInstPrefix: "+p_",
  xmlKeepNamespace: true, xmlRawToken: true, xmlSkipProcInst: false,
};
export type XmlPreferences = typeof xmlDefaults;

export async function decodeXml(text: string, yaml: YamlModule, work: NativeWork, prefs: XmlPreferences): Promise<Node> {
  const parser = parseXmlSteps(text, {
    expectedEncoding: "UTF-8", maxDepth: work.limits.maxDepth, maxNodes: work.limits.maxParserNodes,
    maxContentNodes: work.limits.maxParserNodes, maxAttributes: work.limits.maxParserNodes,
    maxTextLength: work.limits.maxScalarBytes,
  });
  let step = parser.next();
  while (!step.done) { const tick = work.tick(step.value); if (tick) await tick; step = parser.next(); }
  const root = step.value;
  let nodes = 0;
  const admit = () => { if (++nodes > work.limits.maxParserNodes) throw new MikeError("yq limit exceeded: maxParserNodes"); };
  const scalar = (value: string | null): Scalar => {
    if (value !== null && utf8ByteLength(value) > work.limits.maxScalarBytes) throw new MikeError("yq limit exceeded: maxScalarBytes");
    admit();
    return new yaml.Scalar(value);
  };
  const name = (item: XmlName): string => {
    if (!prefs.xmlKeepNamespace) return item.localName;
    if (prefs.xmlRawToken || item.name.startsWith("xmlns:") || item.name === "xmlns") return item.name;
    return item.namespace ? `${item.namespace}:${item.localName}` : item.localName;
  };
  const comment = (text: string) => text.trimEnd().split("\n").map(line => line && !line.startsWith(" ") ? ` ${line}` : line).join("\n");
  const join = (old: string | null | undefined, value: string) => old ? `${old} ${value}` : value;
  const project = async (content: readonly XmlContent[], attributes: readonly [string, string][], depth: number): Promise<Node> => {
    work.depth(depth);
    const entries = new Map<string, { key: Scalar; values: Node[] }>();
    const data: Scalar[] = [];
    let head = "", line = "", foot = "";
    let state = "";
    const add = (key: string, value: Node) => {
      const entry = entries.get(key);
      if (entry) entry.values.push(value);
      else {
        const node = scalar(key);
        if (foot) { node.commentBefore = foot; foot = ""; }
        entries.set(key, { key: node, values: [value] });
      }
    };
    for (const [key, value] of attributes) add(prefs.xmlAttributePrefix + key, scalar(value));
    for (const item of content) {
      { const tick = work.tick(); if (tick) await tick; }
      if (item.kind === "element") {
        add(name(item), await project(item.content, item.attributes.map(attribute => [name(attribute), attribute.value]), depth + 1));
        state = "started";
      } else if (item.kind === "processing-instruction") {
        if (!prefs.xmlSkipProcInst) add(prefs.xmlProcInstPrefix + item.target, scalar(item.text));
      } else if (item.kind === "text" || item.kind === "cdata") {
        const value = item.text.trim();
        if (value) { data.push(scalar(value)); state = "chardata"; }
      } else if (state === "chardata") line = join(line, comment(item.text));
      else if (state === "started") {
        foot = join(foot, comment(item.text));
      } else head = join(head, comment(item.text));
    }
    const sequence = (values: Node[]): Node => {
      if (values.length === 1) return values[0]!;
      admit();
      const seq = new yaml.YAMLSeq<Node>();
      seq.items = values;
      return seq;
    };
    const value = data.length ? sequence(data) : undefined;
    if (!entries.size) {
      const leaf = value ?? scalar(null);
      if (head) leaf.commentBefore = head;
      if (line) {
        if (yaml.isSeq(leaf)) (leaf.items[0] as Node).commentBefore = line;
        else leaf.comment = line;
      }
      if (foot) leaf.comment = join(leaf.comment, foot);
      return leaf;
    }
    admit();
    const map = new yaml.YAMLMap<Scalar, Node>();
    if (value) {
      const key = scalar(prefs.xmlContentName);
      if (head) key.commentBefore = head;
      if (line) key.comment = line;

      map.items.push(new yaml.Pair(key, value));
    }
    for (const { key, values } of entries.values()) {
      if (!map.items.length && head) key.commentBefore = head;
      const child = sequence(values);
      if (!yaml.isMap(child) && !yaml.isSeq(child) && child.commentBefore) {
        if (yaml.isScalar(child) && child.value === null) child.comment = join(child.comment, child.commentBefore);
        else key.commentBefore = key.commentBefore ? `${key.commentBefore}\n${child.commentBefore.trim()}` : child.commentBefore;
        delete child.commentBefore;
      }
      map.items.push(new yaml.Pair(key, child));
    }
    if (foot) map.comment = foot;
    return map;
  };
  const content: XmlContent[] = [...(root.prolog ?? []), root, ...(root.epilog ?? [])];
  if (root.declaration) {
    let start = 5;
    while (" \t\r\n".includes(root.declaration[start] ?? "\0")) start++;
    content.unshift({ kind: "processing-instruction", target: "xml", text: root.declaration.slice(start, -2) });
  }
  return project(content, [], 0);
}
