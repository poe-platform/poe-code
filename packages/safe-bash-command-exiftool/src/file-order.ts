import type { Invocation } from "./arguments.js";
import type { Resources } from "./resources.js";
import { isNumericShift } from "./shifts.js";

/** Filename keys need no file reads; ISO keys come from the bounded metadata pass. */
export function sortFiles(invocation: Invocation, resources: Resources, iso?: readonly number[]): void {
  if (!invocation.fileOrder) return;
  const files = invocation.files;
  resources.admit("work", files.length * 2);
  // Decorated entries, references and native stable-sort scratch space.
  resources.admit("retained", files.length * 192);
  const entries = files.map((file, index) => {
    if (iso) return { file, key: "", numeric: Number.isFinite(iso[index]), number: iso[index]! };
    resources.admit("work", file.length * 16 + 1);
    resources.admit("retained", file.length * 64 + 64);
    const name = file.slice(file.lastIndexOf("/") + 1);
    const numeric = isNumericShift(name);
    let key = "";
    if (!numeric) {
      // Match the reference's twelve-digit padding without locale-dependent
      // collation. The original spelling remains the file operand.
      for (let index = 0; index < name.length;) {
        const start = index;
        while (index < name.length && name[index]! >= "0" && name[index]! <= "9") index++;
        if (index > start) key += name.slice(start, index).padStart(12, "0");
        else key += name[index++];
      }
    }
    return { file, key, numeric, number: numeric ? Number(name.replace(",", ".")) : 0 };
  });
  try {
    entries.sort((a, b) => {
      resources.admit("work", a.key.length + b.key.length + 1);
      const comparison = a.numeric && b.numeric ? (a.number < b.number ? -1 : a.number > b.number ? 1 : 0)
        : a.numeric !== b.numeric ? (a.numeric ? -1 : 1)
        : a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
      return invocation.fileOrder!.startsWith("-") ? -comparison : comparison;
    });
    resources.signal.throwIfAborted();
    for (let index = 0; index < files.length; index++) files[index] = entries[index]!.file;
  } finally {
    entries.length = 0;
  }
}
