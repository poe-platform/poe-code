import type { Budget } from "./budget.js";
import type { StoredTree } from "./stored-tree.js";

/** Resolve already-validated destinations without retaining URLs or path stacks
 * in memory. Offsets, path segments and continuations stay in caller storage. */
export async function resolveStoredBase(tree: StoredTree, root: number, base: number, budget: Budget): Promise<number> {
  const text = tree.text;
  const parts = async (value: number) => {
    const length = (await text.info(value)).length;
    let offset = 0, scheme = 0, path = 0, query = length, fragment = length, lastSlash = -1;
    let prefix = true, authority = await text.at(value, 0) === "/" && await text.at(value, 1) === "/";
    if (authority) path = 2;
    for await (const character of text.characters(value)) {
      budget.work(character.length);
      const checkpoint = budget.checkpoint(); if (checkpoint) await checkpoint;
      if (prefix && character === ":") { scheme = offset + 1; path = scheme + 2; authority = true; prefix = false; }
      if ("/?#".includes(character)) prefix = false;
      if (authority && offset >= path && "/?#".includes(character)) { path = offset; authority = false; }
      if (character === "#") { fragment = offset; break; }
      if (character === "?" && query === length) query = offset;
      if (character === "/" && query === length && !authority) lastSlash = offset;
      offset += character.length;
    }
    if (authority) path = Math.min(query, fragment, length);
    return { scheme, path, end: Math.min(query, fragment), fragment, lastSlash };
  };
  const target = await parts(root), origin = await parts(base);
  if (!root) return text.slice(base, 0, origin.fragment);
  if (target.scheme) return root;
  if (await text.at(root, 0) === "/" && await text.at(root, 1) === "/") return text.concat(await text.slice(base, 0, origin.scheme), root);
  const first = await text.at(root, 0);
  if (first === "#") return text.concat(await text.slice(base, 0, origin.fragment), root);
  if (first === "?") return text.concat(await text.slice(base, 0, origin.end), root);
  let path = await text.slice(root, 0, target.end);
  if (first !== "/") path = await text.concat(
    origin.lastSlash >= origin.path ? await text.slice(base, origin.path, origin.lastSlash + 1) : await text.from("/"), path);
  const pending = tree.stack(1);
  let offset = 1, start = 1, small = "", result = 0;
  const segment = async (end: number, final: boolean): Promise<void> => {
    const dot = small.toLowerCase().replaceAll("%2e", ".");
    if (dot === "..") await pending.pop();
    else if (dot !== ".") await pending.push(await text.slice(path, start, end));
    if (final && (dot === "." || dot === "..")) await pending.push(0);
    start = end + 1; small = "";
  };
  for await (const character of text.characters(await text.slice(path, 1))) {
    budget.work(character.length);
    const checkpoint = budget.checkpoint(); if (checkpoint) await checkpoint;
    if (character === "/") await segment(offset, false);
    else if (small.length < 7) small += character;
    offset += character.length;
  }
  await segment(offset, true);
  for (let entry = await pending.pop(); entry; entry = await pending.pop()) {
    budget.work(1); const checkpoint = budget.checkpoint(); if (checkpoint) await checkpoint;
    result = await text.concat(await text.concat(await text.from("/"), entry[0]!), result);
  }
  return text.concat(await text.concat(await text.slice(base, 0, origin.path), result || await text.from("/")), await text.slice(root, target.end));
}
