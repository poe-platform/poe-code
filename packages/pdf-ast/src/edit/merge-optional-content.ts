import { cosArray, cosDict, cosName, dictGet, dictSet, type PdfCosDict, type PdfCosNode } from "../ast.js";
import { PdfError } from "../errors.js";

type Steps<T> = Generator<PdfCosNode | undefined, T, PdfCosNode | undefined>;
function unsupported(reason: string): never { throw new PdfError("E_CAPABILITY", `Cannot merge PDF optional content: ${reason}`); }

/** Inputs have already been cloned through the page copier's identity map. */
export function* mergeOptionalContentSteps(previous: PdfCosNode, incoming: PdfCosNode): Steps<PdfCosDict> {
  function* dict(node: PdfCosNode | undefined): Steps<PdfCosDict> {
    const value = yield node;
    if (value?.kind !== "dict") unsupported("expected dictionary");
    return cosDict(Object.fromEntries(value.entries.map(({ key, value }) => [key.decoded, value])));
  }
  function* array(node: PdfCosNode | undefined): Steps<readonly PdfCosNode[]> {
    if (!node) return [];
    const value = yield node;
    if (value?.kind !== "array") unsupported("expected array");
    return value.items;
  }
  function id(node: PdfCosNode): number {
    if (node.kind !== "ref") unsupported("group must be indirect");
    return node.objectNumber;
  }
  const parts: { groups: readonly PdfCosNode[]; defaults: PdfCosDict; configs: PdfCosDict[] }[] = [];
  for (const input of [previous, incoming]) {
    const props = yield* dict(input);
    if (props.entries.some(({ key }) => !["OCGs", "D", "Configs"].includes(key.decoded))) unsupported("extended properties");
    const groups = yield* array(dictGet(props, "OCGs")), identities = new Set<number>();
    for (const group of groups) {
      const number = id(group);
      if (identities.has(number)) unsupported("duplicate group");
      identities.add(number);
      const value = yield* dict(group), type = yield dictGet(value, "Type");
      if (type?.kind !== "name" || type.decoded !== "OCG") unsupported("invalid group");
    }
    function* config(node: PdfCosNode | undefined, alternate: boolean): Steps<PdfCosDict> {
      const value = node ? yield* dict(node) : cosDict({});
      if (value.entries.some(({ key }) => !["Name", "Creator", "BaseState", "ON", "OFF", "Intent", "Order", "ListMode", "RBGroups", "Locked"].includes(key.decoded))) unsupported("usage applications or extended configuration");
      const intent = yield dictGet(value, "Intent");
      if (intent && !(intent.kind === "name" && intent.decoded === "View")) unsupported("non-View intent");
      const base = yield dictGet(value, "BaseState");
      const state = base === undefined ? "ON" : base.kind === "name" ? base.decoded : "";
      if (!["ON", "OFF", ...(alternate ? ["Unchanged"] : [])].includes(state)) unsupported("ambiguous base state");
      const on = new Set<number>(), off = new Set<number>();
      for (const [key, set] of [["ON", on], ["OFF", off]] as const) for (const group of yield* array(dictGet(value, key))) {
        if (!identities.has(id(group))) unsupported("configuration references an unregistered group");
        set.add(id(group));
      }
      if ([...on].some(number => off.has(number))) unsupported("conflicting state overrides");
      for (const member of yield* array(dictGet(value, "Locked"))) if (!identities.has(id(member))) unsupported("unregistered locked group");
      for (const radio of yield* array(dictGet(value, "RBGroups"))) for (const member of yield* array(radio)) if (!identities.has(id(member))) unsupported("unregistered radio group");
      const pending = [...yield* array(dictGet(value, "Order"))], seen = new Set<number>();
      while (pending.length) {
        const member = pending.pop()!;
        if (member.kind === "ref" && identities.has(member.objectNumber)) continue;
        if (member.kind === "ref") {
          if (seen.has(member.objectNumber)) unsupported("cyclic or repeated order array");
          seen.add(member.objectNumber);
        }
        const resolved = yield member;
        if (resolved?.kind === "array") for (const item of resolved.items) pending.push(item);
        else if (resolved?.kind !== "string") unsupported("invalid order member");
      }
      // Unchanged alternates intentionally affect only their explicit members.
      dictSet(value, "ON", cosArray(groups.filter(group => on.has(id(group)) || (state === "ON" && !off.has(id(group))))));
      dictSet(value, "OFF", cosArray(groups.filter(group => off.has(id(group)) || (state === "OFF" && !on.has(id(group))))));
      dictSet(value, "BaseState", cosName(alternate ? "Unchanged" : "ON"));
      return value;
    }
    const defaults = yield* config(dictGet(props, "D"), false), configs: PdfCosDict[] = [];
    for (const node of yield* array(dictGet(props, "Configs"))) configs.push(yield* config(node, true));
    parts.push({ groups, defaults, configs });
  }
  const left = parts[0]!, right = parts[1]!;
  const defaults = left.defaults;
  for (const field of ["ON", "OFF", "Order", "Locked", "RBGroups"]) {
    const a = yield* array(dictGet(defaults, field)), b = yield* array(dictGet(right.defaults, field));
    if (a.length || b.length) dictSet(defaults, field, cosArray([...a, ...b]));
  }
  return cosDict({ OCGs: cosArray([...left.groups, ...right.groups]), D: defaults, Configs: cosArray([...left.configs, ...right.configs]) });
}
