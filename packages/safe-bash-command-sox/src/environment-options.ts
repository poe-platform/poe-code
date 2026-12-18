// SoX strtoargv quoting only: no shell expansion, execution, or device lookup.
export function environmentArguments(text: string): string[] {
  const args: string[] = [];
  if (text.includes("\0")) throw new Error("SOX_OPTS must not contain NUL");
  for (let index = 0; index < text.length;) {
    if (" \t\r\n\v\f".includes(text[index]!)) {
      index++;
      continue;
    }
    if (args.length >= 4096) throw new Error("SOX_OPTS token limit exceeded");
    let token = "", quote = "";
    for (; index < text.length; index++) {
      const char = text[index]!;
      if (!quote && " \t\r\n\v\f".includes(char)) break;
      if ((char === '"' || char === "'") && (!quote || quote === char))
        quote = quote ? "" : char;
      else if (char === "\\" && text[index + 1] !== undefined &&
               quote !== "'" && (!quote || text[index + 1] === '"'))
        token += text[++index];
      else token += char;
    }
    args.push(token);
  }
  return args;
}
