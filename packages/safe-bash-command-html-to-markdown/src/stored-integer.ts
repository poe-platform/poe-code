import type { Budget } from "./budget.js";
import { htmlSpace } from "./text.js";
import type { TextStore } from "./stored-text.js";

/** HTML's signed decimal prefix, normalized in storage without numeric rounding. */
export async function storedInteger(text: TextStore, root: number, budget: Budget): Promise<number> {
  let offset = 0, start = -1, end = 0, negative = false, digits = false, leading = true;
  for await (const character of text.characters(root)) {
    budget.work(1); const checkpoint = budget.checkpoint(); if (checkpoint) await checkpoint;
    if (leading && htmlSpace(character)) { offset++; continue; }
    if (leading && (character === "+" || character === "-")) { negative = character === "-"; leading = false; offset++; continue; }
    leading = false;
    if (character < "0" || character > "9") break;
    digits = true;
    if (start < 0 && character !== "0") start = offset;
    end = ++offset;
  }
  if (!digits) return 0;
  if (start < 0) return text.from("0");
  const magnitude = await text.slice(root, start, end);
  return negative ? text.concat(await text.from("-"), magnitude) : magnitude;
}

/** Add one signed unit using a stored suffix, retaining only one leaf at a time. */
export async function stepInteger(text: TextStore, root: number, step: number, budget: Budget): Promise<number> {
  const negative = await text.at(root, 0) === "-", length = (await text.info(root)).length;
  if (length === 1 && await text.at(root, 0) === "0") return text.from(String(step));
  const increase = negative === (step < 0), terminal = increase ? "9" : "0";
  let offset = length;
  for await (const chunk of text.chunks(root, true)) {
    for (let index = chunk.length - 1; index >= 0; index--) {
      budget.work(1); const checkpoint = budget.checkpoint(); if (checkpoint) await checkpoint;
      const character = chunk[index]!;
      if (character === "-") break;
      offset--;
      if (character === terminal) continue;
      const digit = Number(character) + (increase ? 1 : -1);
      const prefix = await text.slice(root, 0, offset);
      let result = await text.concat(prefix, await text.from(String(digit)));
      result = await text.concat(result, await text.repeat(await text.from(increase ? "0" : "9"), length - offset - 1));
      if (!increase && offset === Number(negative) && digit === 0) {
        result = await text.slice(result, offset + 1);
        if (!result) return text.from("0");
        if (negative) result = await text.concat(await text.from("-"), result);
      }
      return result;
    }
  }
  const magnitude = await text.concat(await text.from("1"), await text.repeat(await text.from("0"), length - Number(negative)));
  return negative ? text.concat(await text.from("-"), magnitude) : magnitude;
}
