import type { Invocation } from "./arguments.js";
import type { MetadataTag } from "./png.js";
import type { Resources } from "./resources.js";
import { textTagLabel } from "./presentation.js";
import { printable } from "./scalar.js";
import { escapeValue } from "./escaping.js";

/** Compare group-qualified tags in extraction order, including one-sided values. */
export function* renderDiff(file: string, other: string, left: readonly MetadataTag[], right: readonly MetadataTag[], invocation: Invocation, resources: Resources): Generator<string> {
  resources.admit("work", left.length + right.length + file.length + other.length);
  resources.admit("retained", (left.length + right.length) * 256 + (file.length + other.length + 32) * 2);
  const groups = new Map<string, { left: MetadataTag[]; right: MetadataTag[] }>();
  for (const [side, tags] of [["left", left], ["right", right]] as const) for (const tag of tags) {
    resources.admit("work", tag.group.length + 1);
    let group = groups.get(tag.group);
    if (!group) { group = { left: [], right: [] }; groups.set(tag.group, group); }
    group[side].push(tag);
  }
  yield "======== diff < " + file + " > " + other + "\n";
  let different = false;
  const row = (side: "<" | ">", tag: MetadataTag, blank = false): string => {
    const extent = tag.group.length + tag.name.length * 2 + tag.value.length + 64;
    resources.admit("work", extent * 8);
    resources.admit("retained", extent * 16);
    const compact = invocation.style === "compact" || invocation.style === "values";
    const label = invocation.style === "values" ? tag.name + ": " : textTagLabel(tag.name, invocation, resources, tag.group);
    const group = compact ? "[" + tag.group + "]" : ("[" + tag.group + "]").padEnd(15);
    const prefix = blank ? " ".repeat(group.length + label.length - 1) + ": " : group + " " + label;
    const value = invocation.escapeC ? escapeValue(tag.value, "c", resources) : printable(tag.value, { ...resources.limits, signal: resources.signal });
    return side + " " + prefix + value + "\n";
  };
  for (const group of groups.values()) {
    const remaining = new Map<string, MetadataTag[]>();
    for (const tag of group.right) {
      resources.admit("work", tag.name.length + 1);
      const values = remaining.get(tag.name);
      if (values) values.push(tag); else remaining.set(tag.name, [tag]);
    }
    const equal = new Set<number>();
    for (const [index, tag] of group.left.entries()) {
      resources.admit("work", tag.name.length + 1);
      const matches = remaining.get(tag.name);
      if (!matches?.length) continue;
      resources.admit("work", matches.length * (tag.value.length + 1) + matches.reduce((sum, entry) => sum + entry.value.length, 0));
      const match = matches.findIndex(entry => entry.value === tag.value);
      if (match >= 0) { matches.splice(match, 1); equal.add(index); }
    }
    for (const [index, tag] of group.left.entries()) {
      resources.admit("work", tag.name.length + 1);
      if (equal.has(index)) continue;
      const matches = remaining.get(tag.name);
      resources.admit("work", matches?.length ?? 0);
      const match = matches?.shift();
      different = true;
      yield row("<", tag);
      if (match) yield row(">", match, true);
    }
    for (const matches of remaining.values()) for (const tag of matches) {
      different = true;
      yield row(">", tag);
    }
  }
  if (!different) yield "(no metadata differences)\n";
}
