export interface DocxConditionalInstruction {
  condition: string;
  whenTrue: string;
  whenFalse: string;
}

export type DocxDocumentField = {id: number; fixed: boolean} & (
  {name: "section-pages"; instruction: string} |
  {name: "section"; instruction: string} |
  {name: "noteref"; instruction: string} |
  {name: "bookmark-page"; target: string} |
  {name: "form-checkbox"; checked?: boolean} |
  {name: "form-dropdown"; entries: import("./retained-input.js").SofficeSnapshot; selected: number; form: Partial<Record<"name" | "Help" | "Hint", import("./retained-input.js").SofficeSnapshot>>} |
  {name: "word-count" | "character-count" | "title" | "keywords" | "subject" | "editing-cycles" | "description" | "initial-creator" | "creator"} |
  {name: "form-text"; form?: Partial<Record<"name" | "Content" | "Help" | "Hint" | "Type", import("./retained-input.js").SofficeSnapshot>>} |
  {name: "alphabetical-index-mark"; key: string} |
  {name: "bibliography-mark"; identifier: string} |
  {name: "bookmark-ref"; target: string} |
  {name: "table-formula"; formula: string; result?: string} |
  {name: "variable-set"; variable: string; value: string; cache?: import("./retained-input.js").SofficeSnapshot} |
  {name: "variable-input"; variable: string; description: string} |
  {name: "variable-get"; variable: string} |
  {name: "user-field-get"; variable: string} |
  {name: "conditional-text"; conditional: DocxConditionalInstruction} |
  {name: "database-display"; column: string} |
  {name: "style-ref"; style: string} |
  {name: "text-input"; description: string} |
  {name: "sequence"; sequence: string; formula?: string; numberFormat?: string; formulaFromCache?: true} |
  {name: "user-defined"; property: string; dataStyle: "N0" | "N99"; value?: import("./retained-input.js").SofficeSnapshot | undefined}
);

/** Writer retains SECTIONPAGES as an unhandled field, without evaluating it. */
export function docxSectionPagesInstruction(instruction: string): string | undefined {
  if (instruction.length <= 256 && !instruction.includes("\0") && docxFieldWords(instruction)[0]?.toUpperCase() === "SECTIONPAGES") return instruction;
}

/** SECTION is an unhandled Word field: preserve its instruction and cached text. */
export function docxSectionInstruction(instruction: string): string | undefined {
  if (instruction.length <= 256 && docxFieldWords(instruction)[0]?.toUpperCase() === "SECTION") return instruction.trim();
}

/** NOTEREF remains opaque even when its bookmark points to a real note. */
export function docxNoteRefInstruction(instruction: string): string | undefined {
  if (instruction.length <= 256 && !instruction.includes("\0") && docxFieldWords(instruction)[0]?.toUpperCase() === "NOTEREF") return instruction;
}

/** Writer imports the complete XE operand as one primary key, not a hierarchy. */
export function docxIndexInstruction(instruction: string): string | undefined {
  if (instruction.length > 256 || instruction.includes("\0")) return;
  const source = instruction.trim();
  if (source.slice(0, 2).toUpperCase() !== "XE" || !source[2] || source[2]!.trim()) return;
  let offset = 2;
  while (offset < source.length && !source[offset]!.trim()) offset++;
  if (source[offset++] !== '"') return;
  let key = "";
  while (offset < source.length && source[offset] !== '"') {
    if (source[offset] === "\\" && (source[offset + 1] === '"' || source[offset + 1] === "\\")) offset++;
    key += source[offset++]!;
  }
  if (!key || source[offset++] !== '"' || source.slice(offset).trim()) return;
  return key;
}

/** SET assigns a hidden string; unsupported grammar keeps its cache opaque. */
export function docxSetInstruction(instruction: string): {variable: string; value: string} | undefined {
  if (instruction.length > 256) return;
  const source = instruction.trim();
  if (source.slice(0, 3).toUpperCase() !== "SET" || !source[3] || source[3]!.trim()) return;
  let offset = 3;
  while (offset < source.length && !source[offset]!.trim()) offset++;
  let variable = "";
  while (offset < source.length && source[offset]!.trim()) {
    const char = source[offset++]!;
    if (char === '"' || char === "\\") return;
    variable += char;
  }
  if (!variable) return;
  while (offset < source.length && !source[offset]!.trim()) offset++;
  if (source[offset] !== '"') {
    const value = source.slice(offset);
    if (!value || value.includes('"') || value.includes("\\")) return;
    return {variable, value};
  }
  offset++;
  let value = "";
  while (offset < source.length && source[offset] !== '"') {
    if (source[offset] === "\\" && source[offset + 1] === '"') offset++;
    value += source[offset++]!;
  }
  if (source[offset++] !== '"' || offset < source.length && source[offset]!.trim()) return;
  const switches = docxFieldWords(source.slice(offset));
  if (switches.length && !(switches.length === 2 && switches[0] === "\\*" && switches[1]!.toUpperCase() === "MERGEFORMAT")) return;
  return {variable, value};
}

/** Writer keeps the ASK hint, including quotes and the space before switches. */
export function docxAskInstruction(instruction: string): {variable: string; description: string} | undefined {
  if (instruction.length > 256 || instruction.includes("\0")) return;
  const source = instruction.trim();
  if (source.slice(0, 3).toUpperCase() !== "ASK" || !source[3] || source[3]!.trim()) return;
  const command = source.slice(3).trimStart().split("\\", 1)[0]!;
  let offset = 0;
  while (offset < command.length && command[offset]!.trim()) offset++;
  const variable = command.slice(0, offset);
  // Writer retains quotes in the first name token; they are part of its identity.
  if (!variable || variable.includes('"') && !(variable.length > 2 && variable.startsWith('"')
    && variable.endsWith('"') && !variable.slice(1, -1).includes('"'))) return;
  return {variable, description: command.slice(offset + 1) || variable};
}

/** Parse REF identity independently of whether it names a string variable or a bookmark. */
export function docxReferenceInstruction(instruction: string): string | undefined {
  const words = docxFieldWords(instruction);
  if (words[0]?.toUpperCase() !== "REF" || !(words.length === 2 ||
    words.length === 4 && words[2] === "\\*" && words[3]!.toUpperCase() === "MERGEFORMAT")) return;
  const name = words[1]!.startsWith('"') && words[1]!.endsWith('"') ? words[1]!.slice(1, -1) : words[1]!;
  if (name && !name.includes('"') && !name.includes("\\")) return name;
}

/** Keep page references live without resolving the bookmark's layout. */
export function docxPageReferenceInstruction(instruction: string): string | undefined {
  if (instruction.includes("\0")) return;
  const words = docxFieldWords(instruction);
  if (words[0]?.toUpperCase() !== "PAGEREF" || !words[1]) return;
  const target = words[1].startsWith('"') && words[1].endsWith('"') ? words[1].slice(1, -1) : words[1];
  if (!target || target.includes('"') || target.includes("\\")) return;
  for (let index = 2; index < words.length; index++) {
    if (words[index] === "\\h") continue;
    if (words[index] === "\\*" && words[++index]?.toUpperCase() === "MERGEFORMAT") continue;
    return;
  }
  return target;
}

/** Translate bounded numeric expressions to Writer syntax; never evaluate the cache. */
export function docxArithmeticInstruction(instruction: string, listSeparator = ",", decimalSymbol = ".", above?: string): string | undefined {
  if (instruction.length > 256) return;
  let command = instruction.trim();
  if (!command.startsWith("=")) return;
  // DomainMapper_Impl::handleFieldFormula ignores number formatting to the end.
  const numberFormat = command.indexOf("\\#");
  if (numberFormat >= 0) command = command.slice(0, numberFormat).trim();
  const formula = command.slice(1);
  if (above !== undefined) {
    let operand = formula.trim();
    if (operand.slice(0, 3).toUpperCase() !== "SUM") return;
    operand = operand.slice(3).trimStart();
    if (!operand.startsWith("(")) return;
    operand = operand.slice(1).trimStart();
    if (operand.slice(0, 5).toUpperCase() !== "ABOVE" || operand.slice(5).trim() !== ")") return;
    const start = formula.toUpperCase().indexOf("ABOVE");
    return formula.slice(0, start) + above + formula.slice(start + 5);
  }
  const translated = formula.split("");
  const groups: {name: string; start: number; open: number; separator?: number}[] = [];
  let operand = true;
  for (let offset = 0; offset < formula.length;) {
    const char = formula[offset++]!;
    if (!char.trim()) continue;
    if (operand) {
      if (char === "+" || char === "-") continue;
      if (char === "(") { groups.push({name: "", start: offset - 1, open: offset - 1}); continue; }
      if (char >= "A" && char <= "Z" || char >= "a" && char <= "z") {
        const start = offset - 1;
        while (offset < formula.length) {
          const letter = formula[offset]!;
          if (!(letter >= "A" && letter <= "Z" || letter >= "a" && letter <= "z")) break;
          offset++;
        }
        const name = formula.slice(start, offset);
        while (offset < formula.length && !formula[offset]!.trim()) offset++;
        if (formula[offset++] !== "(") return;
        groups.push({name, start, open: offset - 1});
        continue;
      }
      let digits = 0, point = false;
      offset--;
      while (offset < formula.length) {
        const digit = formula[offset]!;
        if (digit >= "0" && digit <= "9") digits++;
        else if (digit === "." && !point) point = true;
        // Word configures decimal and list symbols independently. Consume only
        // a comma between digits, after honoring the list separator's priority.
        else if (digit === "," && decimalSymbol === "," && listSeparator !== "," && !point && digits &&
          formula[offset + 1] !== undefined && formula[offset + 1]! >= "0" && formula[offset + 1]! <= "9") {
          translated[offset] = ".";
          point = true;
        }
        else break;
        offset++;
      }
      if (!digits) return;
      if (formula[offset] === "e" || formula[offset] === "E") {
        offset++;
        if (formula[offset] === "+" || formula[offset] === "-") offset++;
        const start = offset;
        while (offset < formula.length && formula[offset]! >= "0" && formula[offset]! <= "9") offset++;
        if (offset === start) return;
      }
      operand = false;
    } else if (char === ")" && groups.length) {
      const group = groups.pop()!;
      // DomainMapper_Impl::convertFieldFormula uses infix AND/OR/ROUND,
      // then maps remaining Word list separators to Writer's vertical bar.
      if (group.separator !== undefined && ["AND", "OR", "ROUND"].includes(group.name.toUpperCase())) {
        translated.fill("", group.start, group.open + 1);
        translated[group.start] = "((";
        translated[group.separator] = `) ${group.name} (`;
        translated[offset - 1] = "))";
        for (const start of [group.open + 1, group.separator + 1])
          for (let at = start; at < formula.length && !formula[at]!.trim(); at++) translated[at] = "";
      }
    }
    else if ((char === listSeparator || char === "|") && groups.at(-1)?.name) {
      if (char === listSeparator) groups.at(-1)!.separator ??= offset - 1;
      translated[offset - 1] = "|";
      operand = true;
    }
    else if ("+-*/^".includes(char)) operand = true;
    else if (char === "<" || char === ">" || char === "=") {
      const start = offset - 1;
      let operator = char === "<" ? "L" : char === ">" ? "G" : "EQ";
      if (char !== "=" && formula[offset] === "=" || char === "<" && formula[offset] === ">") {
        operator = formula[offset] === ">" ? "NEQ" : char === "<" ? "LEQ" : "GEQ";
        translated[offset++] = "";
      }
      // Writer reuses surrounding ASCII spaces only when both are present.
      translated[start] = formula[start - 1] === " " && formula[offset] === " " ? operator : ` ${operator} `;
      operand = true;
    }
    else return;
  }
  return !operand && groups.length === 0 ? translated.join("") : undefined;
}

/** Keep the bounded numeric comparison grammar separate from display evaluation. */
export function docxConditionalInstruction(instruction: string): DocxConditionalInstruction | undefined {
  if (instruction.length > 256) return;
  const tokens: {value: string; quoted: boolean; start: number; end: number}[] = [];
  let offset = 0;
  while (offset < instruction.length) {
    if (!instruction[offset]!.trim()) { offset++; continue; }
    const start = offset, quoted = instruction[offset] === '"';
    let value = "";
    if (quoted) {
      offset++;
      while (offset < instruction.length && instruction[offset] !== '"') {
        if (instruction[offset] === "\\" && instruction[offset + 1] === '"') offset++;
        value += instruction[offset++]!;
      }
      if (instruction[offset++] !== '"' || offset < instruction.length && instruction[offset]!.trim()) return;
    } else {
      while (offset < instruction.length && instruction[offset]!.trim()) value += instruction[offset++]!;
    }
    tokens.push({value, quoted, start, end: offset});
  }
  if (tokens.length !== 6 && !(tokens.length === 8 && tokens[6]!.value === "\\*" && tokens[7]!.value.toUpperCase() === "MERGEFORMAT")) return;
  if (tokens[0]!.value.toUpperCase() !== "IF" || tokens[0]!.quoted || (tokens[2]!.value !== "<" && tokens[2]!.value !== ">" && tokens[2]!.value !== "<=" && tokens[2]!.value !== ">=") || tokens[2]!.quoted || !tokens[4]!.quoted || !tokens[5]!.quoted) return;
  for (const index of [1, 3]) {
    const token = tokens[index]!;
    let digits = 0, point = false, exponent = false;
    for (let at = 0; at < token.value.length; at++) {
      const char = token.value[at]!;
      if (at === 0 && (char === "+" || char === "-")) continue;
      if (char === "." && !point && !exponent) { point = true; continue; }
      if ((char === "e" || char === "E") && digits && !exponent) {
        exponent = true;
        digits = 0;
        if (token.value[at + 1] === "+" || token.value[at + 1] === "-") at++;
        continue;
      }
      if (char < "0" || char > "9") return;
      digits++;
    }
    if (!digits) return;
  }
  return {condition: tokens[1]!.value + instruction.slice(tokens[1]!.end, tokens[3]!.start) + tokens[3]!.value, whenTrue: tokens[4]!.value, whenFalse: tokens[5]!.value};
}

/** Normalize a bounded HYPERLINK destination without changing its query or fragment. */
export function docxHyperlinkInstruction(instruction: string): string | undefined {
  if (instruction.length > 256 || instruction.includes("\0")) return;
  const source = instruction.trim();
  if (source.slice(0, 9).toUpperCase() !== "HYPERLINK" || !source[9] || source[9]!.trim()) return;
  let offset = 9;
  const operand = (): string | undefined => {
    while (offset < source.length && !source[offset]!.trim()) offset++;
    if (offset === source.length) return;
    const quoted = source[offset] === '"';
    if (quoted) offset++;
    let value = "";
    while (offset < source.length && (quoted ? source[offset] !== '"' : !!source[offset]!.trim())) {
      if (quoted && source[offset] === "\\" && (source[offset + 1] === '"' || source[offset + 1] === "\\")) offset++;
      else if (!quoted && source[offset] === '"') return;
      value += source[offset++]!;
    }
    if (quoted && (source[offset++] !== '"' || offset < source.length && source[offset]!.trim())) return;
    return value;
  };
  let uri: string | undefined, anchor: string | undefined;
  while (offset < source.length) {
    const word = operand();
    if (word === undefined) return;
    if (word === "\\l") {
      anchor = operand();
      if (!anchor || anchor.startsWith("\\")) return;
    } else if (word === "\\*") {
      if (operand()?.toUpperCase() !== "MERGEFORMAT") return;
    } else if (uri === undefined && !word.startsWith("\\")) uri = word;
    else return;
  }
  const target = (uri ?? "") + (anchor === undefined ? "" : `#${anchor}`);
  return target || undefined;
}

export function docxFieldWords(instruction: string): string[] {
  const words: string[] = [];
  if (instruction.length > 256) return words;
  let word = "";
  for (const char of instruction) {
    if (char.trim()) word += char;
    else if (word) { words.push(word); word = ""; }
  }
  if (word) words.push(word);
  return words;
}

/** Writer ignores one numeric outline level; keep all other SEQ grammar unchanged. */
function docxSequenceWords(instruction: string): string[] {
  const words = docxFieldWords(instruction), index = words.indexOf("\\s", 2);
  if (index >= 0) {
    const level = words[index + 1];
    if (words[index - 1] === "\\*" || words[index - 1] === "\\r" || index !== words.lastIndexOf("\\s") || !level || level.length !== 1 || level < "1" || level > "9") return [];
    words.splice(index, 2);
  }
  return words;
}

/** Named default increments only; other sequence switches keep their cached text. */
export function docxSequenceInstruction(instruction: string): string | undefined {
  const words = docxSequenceWords(instruction);
  // MERGEFORMAT as the first numeric switch selects the default Arabic format.
  if (words[0]?.toUpperCase() !== "SEQ" || !(words.length === 2 ||
    words.length === 4 && words[2] === "\\*" && (["ARABIC", "Arabic", "arabic"].includes(words[3]!) || words[3] === "MERGEFORMAT") ||
    words.length === 6 && words[2] === "\\*" && words[4] === "\\*" &&
      (["ARABIC", "Arabic", "arabic"].includes(words[3]!) && words[5] === "MERGEFORMAT" || words[3] === "MERGEFORMAT" && ["ARABIC", "Arabic", "arabic", "ROMAN", "roman", "ALPHABETIC", "alphabetic"].includes(words[5]!)))) return;
  const name = words[1]!;
  for (const [index, character] of [...name].entries()) {
    if (character === "_" || character.toLowerCase() !== character.toUpperCase() || index > 0 && character >= "0" && character <= "9") continue;
    return;
  }
  return name;
}

/** Word's automatic-number aliases share AutoNr; ODT uses the result as formula. */
export function docxAutoNumInstruction(instruction: string): {sequence: string; numberFormat?: string; formulaFromCache: true} | undefined {
  const words = docxFieldWords(instruction);
  if (!["AUTONUM", "AUTONUMLGL", "AUTONUMOUT"].includes(words[0]?.toUpperCase() ?? "")) return;
  const formats: Record<string, string> = {Arabic: "1", ROMAN: "I", roman: "i", ALPHABETIC: "A", alphabetic: "a"};
  if (!(words.length === 1 || words.length === 3 && words[1] === "\\*" && (Object.hasOwn(formats, words[2]!) || words[2] === "ARABIC" || words[2] === "arabic" || words[2] === "MERGEFORMAT"))) return;
  return {sequence: "AutoNr", formulaFromCache: true, ...(words.length === 3 && Object.hasOwn(formats, words[2]!) ? {numberFormat: formats[words[2]!]!} : {})};
}

/** ODT retains formulas and per-occurrence formats without evaluating the cached display. */
export function docxSequenceFormulaInstruction(instruction: string): {sequence: string; formula: string; numberFormat?: string} | undefined {
  const words = docxSequenceWords(instruction), formatIndex = words.indexOf("\\*", 2);
  const formats: Record<string, string> = {ROMAN: "I", roman: "i", ALPHABETIC: "A", alphabetic: "a"};
  const format = words[formatIndex + 1];
  const numberFormat = formatIndex >= 0 && format && Object.hasOwn(formats, format) ? formats[format] : undefined;
  const repeat = words.indexOf("\\c", 2);
  const index = repeat < 0 ? words.indexOf("\\r", 2) : repeat;
  if (index === -1 && !numberFormat || index !== -1 && index !== 2 && index !== 4) return;
  const formula = words[index + 1];
  if (index >= 0 && repeat < 0) {
    if (!formula) return;
    const digits = formula[0] === "+" || formula[0] === "-" ? formula.slice(1) : formula;
    if (!digits || [...digits].some(character => character < "0" || character > "9")) return;
  }
  if (index >= 0) words.splice(index, repeat < 0 ? 2 : 1);
  if (numberFormat && words.length === 6 && words[4] === "\\*" && words[5] === "MERGEFORMAT") words.splice(4, 2);
  if (numberFormat && words.length === 4 && words[2] === "\\*") words.splice(2, 2);
  const sequence = docxSequenceInstruction(words.join(" "));
  return sequence === undefined ? undefined : {sequence, formula: index < 0 ? `${sequence}+1` : repeat < 0 ? formula! : sequence, ...(numberFormat ? {numberFormat} : {})};
}

/** The first numeric switch controls display; retain its case independently of identity. */
export function docxPageInstruction(instruction: string): {field: "PAGE" | "NUMPAGES"; numberFormat?: string} | undefined {
  const words = docxFieldWords(instruction), field = words[0]?.toUpperCase();
  if (field !== "PAGE" && field !== "NUMPAGES") return;
  // Only Arabic explicitly selects decimal; its case aliases inherit the section format.
  const formats: Record<string, string | undefined> = {roman: "lowerRoman", ROMAN: "upperRoman", alphabetic: "lowerLetter", ALPHABETIC: "upperLetter", Arabic: "decimal", ARABIC: undefined, arabic: undefined};
  const numericSwitch = Object.hasOwn(formats, words[2]!);
  const numberFormat = numericSwitch ? formats[words[2]!] : undefined;
  if (!(words.length === 1 ||
    words.length === 3 && words[1] === "\\*" && (words[2]?.toUpperCase() === "MERGEFORMAT" || numericSwitch) ||
    words.length === 5 && words[1] === "\\*" && words[3] === "\\*" &&
      (numericSwitch && words[4]?.toUpperCase() === "MERGEFORMAT" || words[2]?.toUpperCase() === "MERGEFORMAT" && Object.hasOwn(formats, words[4]!)))) return;
  return {field, ...(numberFormat ? {numberFormat} : {})};
}

/** Preserve a quoted column as one value; unsupported switches keep the cache opaque. */
export function docxMergefieldInstruction(instruction: string): string | undefined {
  if (instruction.length > 256) return;
  const source = instruction.trim();
  if (source.slice(0, 10).toUpperCase() !== "MERGEFIELD" || !source[10] || source[10]!.trim()) return;
  let offset = 10;
  while (offset < source.length && !source[offset]!.trim()) offset++;
  const quoted = source[offset] === '"';
  if (quoted) offset++;
  let column = "";
  while (offset < source.length && (quoted ? source[offset] !== '"' : !!source[offset]!.trim())) {
    if (quoted && source[offset] === "\\" && source[offset + 1] === '"') offset++;
    else if (!quoted && (source[offset] === '"' || source[offset] === "\\")) return;
    column += source[offset++]!;
  }
  if (!column || quoted && (source[offset++] !== '"' || offset < source.length && source[offset]!.trim())) return;
  const switches = docxFieldWords(source.slice(offset));
  if (switches.length && !(switches.length === 2 && switches[0] === "\\*" && switches[1]!.toUpperCase() === "MERGEFORMAT")) return;
  return column;
}

/** Named paragraph styles only; numeric selectors and switches remain opaque. */
export function docxStyleReferenceInstruction(instruction: string): string | undefined {
  if (instruction.length > 256 || instruction.includes("\0")) return;
  const source = instruction.trim();
  if (source.slice(0, 8).toUpperCase() !== "STYLEREF" || !source[8] || source[8]!.trim()) return;
  let offset = 8;
  while (offset < source.length && !source[offset]!.trim()) offset++;
  const quoted = source[offset] === '"';
  if (quoted) offset++;
  let style = "";
  while (offset < source.length && (quoted ? source[offset] !== '"' : !!source[offset]!.trim())) {
    if (quoted && source[offset] === "\\" && source[offset + 1] === '"') offset++;
    else if (!quoted && (source[offset] === '"' || source[offset] === "\\")) return;
    style += source[offset++]!;
  }
  if (!style.trim() || [...style].every(character => character >= "0" && character <= "9") || quoted && (source[offset++] !== '"' || offset < source.length && source[offset]!.trim())) return;
  const switches = docxFieldWords(source.slice(offset));
  if (switches.length && !(switches.length === 2 && switches[0] === "\\*" && switches[1]!.toUpperCase() === "MERGEFORMAT")) return;
  return style;
}

/** Writer uses the first quoted FILLIN prompt; switches do not replace its current answer. */
export function docxFillinInstruction(instruction: string): string | undefined {
  if (instruction.length > 256) return;
  const source = instruction.trim();
  if (source.slice(0, 6).toUpperCase() !== "FILLIN" || !source[6] || source[6]!.trim()) return;
  const prompt = source.slice(6).trimStart();
  if (!prompt.startsWith('"')) return;
  const end = prompt.indexOf('"', 1);
  if (end < 0) return;
  return prompt.slice(1, end);
}

/** Document properties and variables share the bounded quoted-name grammar. */
export function docxPropertyInstruction(instruction: string, kind: "DOCPROPERTY" | "DOCVARIABLE" = "DOCPROPERTY"): string | undefined {
  if (instruction.length > 256) return;
  const source = instruction.trim();
  if (source.slice(0, 11).toUpperCase() !== kind || !source[11] || source[11]!.trim()) return;
  let offset = 11;
  while (offset < source.length && !source[offset]!.trim()) offset++;
  const quoted = source[offset] === '"';
  if (quoted) offset++;
  let name = "";
  while (offset < source.length && (quoted ? source[offset] !== '"' : !!source[offset]!.trim())) {
    if (quoted && source[offset] === "\\" && source[offset + 1] === '"') offset++;
    else if (!quoted && (source[offset] === '"' || source[offset] === "\\")) return;
    name += source[offset++]!;
  }
  if (!name || quoted && (source[offset++] !== '"' || offset < source.length && source[offset]!.trim())) return;
  const switches = docxFieldWords(source.slice(offset));
  if (switches.length && !(switches.length === 2 && switches[0] === "\\*" && switches[1]!.toUpperCase() === "MERGEFORMAT")) return;
  return name;
}

/** Recognized body fields; unsupported instructions retain their cached display text. */
export function docxBodyField(instruction: string): false | "CITATION" | "SEQ" | "MERGEFIELD" | "STYLEREF" | "FILLIN" | "IF" | "PAGE" | "NUMPAGES" | "NUMWORDS" | "NUMCHARS" | "TITLE" | "KEYWORDS" | "SUBJECT" | "REVNUM" | "COMMENTS" | "AUTHOR" | "LASTSAVEDBY" | "DOCPROPERTY LASTSAVEDBY" {
  if (instruction.length > 256) return false;
  if (docxMergefieldInstruction(instruction)) return "MERGEFIELD";
  if (docxStyleReferenceInstruction(instruction)) return "STYLEREF";
  if (docxFillinInstruction(instruction) !== undefined) return "FILLIN";
  if (docxConditionalInstruction(instruction)) return "IF";
  if (docxSequenceInstruction(instruction)) return "SEQ";
  const words = docxFieldWords(instruction);
  if (words[0]?.toUpperCase() === "CITATION" && words.length > 1) return "CITATION";
  const page = docxPageInstruction(instruction);
  if (page) return page.field;
  for (let i = 0; i < words.length; i++) words[i] = words[i]!.toUpperCase();
  if (words[0] === "NUMCHARS" && words.length === 1) return "NUMCHARS";
  if (words[0] === "DOCPROPERTY") {
    const property = words[1]?.startsWith('"') && words[1].endsWith('"') ? words[1].slice(1, -1) : words[1];
    if (property === "KEYWORDS" || property === "TITLE" || property === "SUBJECT" || property === "COMMENTS") words.splice(0, 2, property);
    if (property === "LASTSAVEDBY") words.splice(0, 2, "DOCPROPERTY LASTSAVEDBY");
    if (property === "REVISIONNUMBER") words.splice(0, 2, "REVNUM");
  }
  return (words[0] === "PAGE" || words[0] === "NUMPAGES" || words[0] === "NUMWORDS" || words[0] === "KEYWORDS" || words[0] === "TITLE" || words[0] === "SUBJECT" || words[0] === "REVNUM" || words[0] === "COMMENTS" || words[0] === "AUTHOR" || words[0] === "LASTSAVEDBY" || words[0] === "DOCPROPERTY LASTSAVEDBY") && (words.length === 1 || words.length === 3 && words[1] === "\\*" && words[2] === "MERGEFORMAT") ? words[0] : false;
}

export function docxPageField(instruction: string): false | "PAGE" | "NUMPAGES" {
  const field = docxBodyField(instruction);
  return field === "PAGE" || field === "NUMPAGES" ? field : false;
}

export class DocxBodyFields {
  private depth = 0;
  numberFormat: string | undefined;
  private instruction = "";
  private result = false;
  suppress = false;
  document: DocxDocumentField | undefined;
  private id = 0;
  private fixed = false;
  hyperlink: string | undefined;

  get dropdown(): number | undefined {
    return this.depth === 1 && this.result && this.instruction.length <= 256
      && this.instruction.trim().toUpperCase() === "FORMDROPDOWN" ? this.id : undefined;
  }

  get indexEntry(): Extract<DocxDocumentField, {name: "alphabetical-index-mark"}> | undefined {
    const key = this.depth === 1 && !this.result ? docxIndexInstruction(this.instruction) : undefined;
    return key === undefined ? undefined : {name: "alphabetical-index-mark", id: this.id, fixed: false, key};
  }

  get stringAssignment(): Extract<DocxDocumentField, {name: "variable-set"}> | undefined {
    const assignment = this.depth === 1 ? docxSetInstruction(this.instruction) : undefined;
    return assignment === undefined ? undefined : {name: "variable-set", id: this.id, fixed: false, ...assignment};
  }

  get stringReference(): Extract<DocxDocumentField, {name: "variable-get"}> | undefined {
    const variable = this.depth === 1 && this.result ? docxReferenceInstruction(this.instruction) : undefined;
    return variable === undefined ? undefined : {name: "variable-get", id: this.id, fixed: false, variable};
  }

  get pageReference(): Extract<DocxDocumentField, {name: "bookmark-page"}> | undefined {
    const target = this.depth === 1 && this.result ? docxPageReferenceInstruction(this.instruction) : undefined;
    return target === undefined ? undefined : {name: "bookmark-page", id: this.id, fixed: false, target};
  }

  get stringInput(): Extract<DocxDocumentField, {name: "variable-input"}> | undefined {
    const input = this.depth === 1 && this.result ? docxAskInstruction(this.instruction) : undefined;
    return input === undefined ? undefined : {name: "variable-input", id: this.id, fixed: false, ...input};
  }

  arithmeticFormula(listSeparator = ",", decimalSymbol = ".", above?: {range: string; result: string}): Extract<DocxDocumentField, {name: "table-formula"}> | undefined {
    const formula = this.depth === 1 && this.result ? docxArithmeticInstruction(this.instruction, listSeparator, decimalSymbol, above?.range) : undefined;
    return formula === undefined ? undefined : {name: "table-formula", id: this.id, fixed: false, formula, ...(above ? {result: above.result} : {})};
  }

  get sequenceFormula(): Extract<DocxDocumentField, {name: "sequence"}> | undefined {
    const sequence = this.depth === 1 && this.result ? docxSequenceFormulaInstruction(this.instruction) : undefined;
    return sequence === undefined ? undefined : {name: "sequence", id: this.id, fixed: false, ...sequence};
  }

  autoNumber(): Extract<DocxDocumentField, {name: "sequence"}> | undefined {
    const sequence = this.depth === 1 && this.result ? docxAutoNumInstruction(this.instruction) : undefined;
    return sequence === undefined ? undefined : {name: "sequence", id: this.id, fixed: false, ...sequence};
  }

  get legacyCheckbox(): number | undefined {
    return this.depth === 1 && this.result && this.instruction.length <= 256 && this.instruction.trim().toUpperCase() === "FORMCHECKBOX" ? this.id : undefined;
  }

  get userVariable(): Extract<DocxDocumentField, {name: "user-field-get"}> | undefined {
    const variable = this.depth === 1 && this.result ? docxPropertyInstruction(this.instruction, "DOCVARIABLE") : undefined;
    return variable === undefined ? undefined : {name: "user-field-get", id: this.id, fixed: false, variable};
  }

  get customProperty(): {property: string; id: number; fixed: boolean} | undefined {
    const property = this.depth === 1 && this.result ? docxPropertyInstruction(this.instruction) : undefined;
    return property === undefined ? undefined : {property, id: this.id, fixed: this.fixed};
  }

  marker(type: string | undefined, id = 0, fixed = false): false | "PAGE" | "NUMPAGES" {
    if (type === "begin") {
      if (this.depth++ === 0) { this.instruction = ""; this.numberFormat = undefined; this.result = false; this.suppress = false; this.document = undefined; this.hyperlink = undefined; this.id = id; this.fixed = fixed; }
      else if (!this.result) this.instruction = " ".repeat(257);
    } else if (type === "separate" && this.depth === 1 && !this.result) {
      this.result = true;
      this.hyperlink = docxHyperlinkInstruction(this.instruction);
      const sectionPages = docxSectionPagesInstruction(this.instruction);
      if (sectionPages !== undefined) { this.document = {name: "section-pages", id: this.id, fixed: false, instruction: sectionPages}; return false; }
      const assignment = this.stringAssignment;
      if (assignment) { this.document = assignment; this.suppress = true; return false; }
      const noteref = docxNoteRefInstruction(this.instruction);
      if (noteref !== undefined) { this.document = {name: "noteref", instruction: noteref, id: this.id, fixed: false}; return false; }
      const section = docxSectionInstruction(this.instruction);
      if (section !== undefined) { this.document = {name: "section", instruction: section, id: this.id, fixed: false}; return false; }
      // Keep the current result separate from the form's default and prompts.
      if (this.instruction.length <= 256 && this.instruction.trim().toUpperCase() === "FORMTEXT") { this.document = {name: "form-text", id: this.id, fixed: false}; return false; }
      const field = docxBodyField(this.instruction);
      if (field === "NUMWORDS" || field === "NUMCHARS") { this.document = {name: field === "NUMWORDS" ? "word-count" : "character-count", id: this.id, fixed: false}; return false; }
      if (field === "CITATION") { this.document = {name: "bibliography-mark", id: this.id, fixed: false, identifier: this.instruction}; return false; }
      if (field === "FILLIN") { this.document = {name: "text-input", id: this.id, fixed: false, description: docxFillinInstruction(this.instruction)!}; return false; }
      if (field === "MERGEFIELD") { this.document = {name: "database-display", id: this.id, fixed: false, column: docxMergefieldInstruction(this.instruction)!}; return false; }
      if (field === "STYLEREF") { this.document = {name: "style-ref", id: this.id, fixed: false, style: docxStyleReferenceInstruction(this.instruction)!}; return false; }
      if (field === "SEQ") { this.document = {name: "sequence", id: this.id, fixed: false, sequence: docxSequenceInstruction(this.instruction)!}; return false; }
      if (field === "IF") { this.document = {name: "conditional-text", id: this.id, fixed: false, conditional: docxConditionalInstruction(this.instruction)!}; return false; }
      if (field === "KEYWORDS" || field === "TITLE" || field === "SUBJECT" || field === "REVNUM" || field === "COMMENTS" || field === "AUTHOR" || field === "LASTSAVEDBY" || field === "DOCPROPERTY LASTSAVEDBY") { this.document = {name: field === "KEYWORDS" ? "keywords" : field === "TITLE" ? "title" : field === "SUBJECT" ? "subject" : field === "REVNUM" ? "editing-cycles" : field === "COMMENTS" ? "description" : field === "AUTHOR" ? "initial-creator" : "creator", id: this.id, fixed: field === "AUTHOR" || field === "LASTSAVEDBY" || this.fixed}; return false; }
      this.numberFormat = docxPageInstruction(this.instruction)?.numberFormat;
      this.suppress = !!field;
      return field;
    } else if (type === "end" && this.depth && --this.depth === 0) {
      const page = !this.result && docxBodyField(this.instruction);
      this.numberFormat = docxPageInstruction(this.instruction)?.numberFormat;
      this.document = undefined;
      this.hyperlink = undefined;
      this.suppress = false;
      return page === "PAGE" || page === "NUMPAGES" ? page : false;
    }
    return false;
  }

  addInstruction(text: string): void {
    // Keep at most one extra character to mark an oversized instruction as opaque.
    if (this.depth === 1 && !this.result) this.instruction += text.slice(0, 257 - this.instruction.length);
  }
}
