export const signalNumbers = { HUP: 1, INT: 2, QUIT: 3, USR1: 10, USR2: 12, PIPE: 13, ALRM: 14, TERM: 15 } as const;
export type Signal = keyof typeof signalNumbers;

export function signalName(value: string): Signal | "EXIT" {
  const name = value.startsWith("SIG") ? value.slice(3) : value;
  if (name === "EXIT" || name === "0") return "EXIT";
  if (Object.hasOwn(signalNumbers, name)) return name as Signal;
  for (const signal of Object.keys(signalNumbers) as Signal[]) if (String(signalNumbers[signal]) === name) return signal;
  throw new SyntaxError(`Unsupported signal: ${value}`);
}
