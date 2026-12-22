import type { MediaBudgetTracker } from "@poe-code/mp4-ast";

export function formatMuxStats(format: string, fields: Readonly<Record<string, string | number>>, budget: MediaBudgetTracker): string {
  let record = "";
  let reserved = 0;
  try {
    for (let index = 0; index < format.length; index++) {
      budget.checkCpu();
      let value: string;
      if (format[index] === "\\") {
        value = format[++index] ?? "";
      } else if (format[index] === "{") {
        const end = format.indexOf("}", index + 1);
        if (end < 0) throw new Error("-stats_mux_pre_fmt: missing closing brace");
        const field = format.slice(index + 1, end);
        if (!Object.hasOwn(fields, field)) throw new Error(`-stats_mux_pre_fmt: unknown directive '${field}'`);
        value = String(fields[field]);
        index = end;
      } else {
        let end = index + 1;
        while (end < format.length && format[end] !== "{" && format[end] !== "\\") {
          if (end % 1024 === 0) budget.checkCpu();
          end++;
        }
        value = format.slice(index, end);
        index = end - 1;
      }
      budget.allocateMemory(value.length * 2);
      reserved += value.length * 2;
      record += value;
      budget.checkOutputBytes(record.length + 1);
    }
    return record + "\n";
  } finally {
    budget.releaseMemory(reserved);
  }
}
