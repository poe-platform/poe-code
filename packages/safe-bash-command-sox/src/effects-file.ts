// SoX 14.4.2 read_user_effects/strtoargv: each text line starts a new chain.
export function effectFileArguments(text: string): string[] {
  if (text.includes("\0") || (text.length && !text.endsWith("\n")))
    throw new Error("Effects file must be text ending with a newline");
  const args: string[] = [];
  const append = (token: string) => {
    if (args.length >= 4096) throw new Error("Effect token limit exceeded");
    args.push(token);
  };
  let lineStart = true;
  for (let index = 0; index < text.length;) {
    const char = text[index]!;
    if (" \t\r\n\v\f".includes(char)) {
      if (char === "\n") lineStart = true;
      index++;
      continue;
    }
    let token = "", quote = "";
    for (; index < text.length && text[index] !== "\n"; index++) {
      const char = text[index]!;
      if (!quote && " \t\r\v\f".includes(char)) break;
      if ((char === '"' || char === "'") && (!quote || quote === char))
        quote = quote ? "" : char;
      else if (char === "\\" && text[index + 1] !== undefined && text[index + 1] !== "\n" &&
               quote !== "'" && (!quote || text[index + 1] === '"'))
        token += text[++index];
      else token += char;
    }
    if (lineStart && args.length && args.at(-1) !== ":" && token !== ":") append(":");
    append(token);
    lineStart = false;
  }
  return args;
}
