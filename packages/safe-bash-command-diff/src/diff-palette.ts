export type DiffColors = Record<0 | 1 | 31 | 32 | 36, string>;

/** GNU terminfo capability syntax, including escaped separators and controls. */
export function parsePalette(value: string): DiffColors | string {
  const capabilities: Record<string, string> = { lc: "\x1b[", rc: "m", ec: "", rs: "0", hd: "1", ln: "36", de: "31", ad: "32" };
  let index = 0;
  while (index < value.length) {
    if (value[index] === ":") { index++; continue; }
    const name = value.slice(index, index + 2);
    if (value[index + 2] !== "=") return "diff: unparsable value for --palette\n";
    index += 3;
    let text = "", valid = true;
    while (index < value.length && value[index] !== ":") {
      let character = value[index++]!;
      if (character === "\\") {
        character = value[index++] ?? "";
        if (!character) { valid = false; break; }
        const hex = character === "x" || character === "X";
        if (hex || character >= "0" && character <= "7") {
          const digits = hex ? "0123456789abcdef" : "01234567";
          let code = hex ? 0 : Number(character);
          while (index < value.length && digits.includes(value[index]!.toLowerCase())) {
            code = (code * digits.length + digits.indexOf(value[index++]!.toLowerCase())) & 255;
          }
          character = String.fromCharCode(code);
        } else {
          character = ({ a: "\x07", b: "\b", e: "\x1b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v", _: " ", "?": "\x7f" } as Record<string, string>)[character] ?? character;
        }
      } else if (character === "^") {
        const control = value[index++];
        if (control === undefined || control !== "?" && (control < "@" || control > "~")) { valid = false; break; }
        character = String.fromCharCode(control === "?" ? 127 : control.charCodeAt(0) & 31);
      }
      text += character;
    }
    if (!valid || !Object.hasOwn(capabilities, name)) return `diff: unrecognized prefix: ${name}\ndiff: unparsable value for --palette\n`;
    capabilities[name] = text;
  }
  const colors = {} as DiffColors;
  for (const [code, name] of [[0, "rs"], [1, "hd"], [31, "de"], [32, "ad"], [36, "ln"]] as const) {
    colors[code] = capabilities.lc! + capabilities[name]! + capabilities.rc!;
  }
  return colors;
}
