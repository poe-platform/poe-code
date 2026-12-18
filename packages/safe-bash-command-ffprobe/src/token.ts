/** FFmpeg av_get_token quoting, escaping and whitespace rules. */
export function readProbeToken(input: string, at: number, delimiters: string) {
  const whitespace = " \t\r\n";
  while (at < input.length && whitespace.includes(input[at]!)) at++;
  let text = "", protectedEnd = 0;
  while (at < input.length && !delimiters.includes(input[at]!)) {
    const character = input[at++]!;
    if (character === "\\" && at < input.length) {
      text += input[at++]!;
      protectedEnd = text.length;
    } else if (character === "'") {
      while (at < input.length && input[at] !== "'") text += input[at++]!;
      if (at < input.length) { at++; protectedEnd = text.length; }
    } else text += character;
  }
  let end = text.length;
  while (end > protectedEnd && whitespace.includes(text[end - 1]!)) end--;
  return { text: text.slice(0, end), at };
}
