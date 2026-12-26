import type {XmlElement} from "safe-bash-docx-engine";
import type {Inline} from "./ast-types.js";
import type {AdapterContext} from "./types.js";

export const mathNamespaces = new Set([
  "http://schemas.openxmlformats.org/officeDocument/2006/math",
  "http://purl.oclc.org/ooxml/officeDocument/math"
]);

/** Serialize operands with explicit TeX groups; never flatten unknown OMML. */
export async function readDocxMath(root: XmlElement, ctx: AdapterContext, children: (node: XmlElement) => readonly XmlElement[]): Promise<Inline[]> {
  const unsupported = Symbol("unsupported OMML");
  let current = root;
  const contents = (node: XmlElement, properties?: string, settings: Record<string, string> = {}): readonly XmlElement[] => {
    if (node.content.some(token => (token.kind === "text" || token.kind === "cdata") && token.text.trim())) throw unsupported;
    const result: XmlElement[] = [];
    for (const child of children(node)) {
      ctx.checkpoint();
      if (child.namespace !== root.namespace) {
        if (node.localName === "r" && child.localName === "rPr" && [
          "http://schemas.openxmlformats.org/wordprocessingml/2006/main", "http://purl.oclc.org/ooxml/wordprocessingml/main"
        ].includes(child.namespace)) continue;
        throw unsupported;
      }
      if (child.localName === properties) {
        for (const property of children(child)) {
          ctx.checkpoint();
          if (property.namespace !== root.namespace) throw unsupported;
          // These properties change presentation, not the mathematical operands.
          if (property.localName === "ctrlPr") continue;
          if (properties === "rPr" && ["sty", "brk", "aln"].includes(property.localName)) continue;
          if (properties === "oMathParaPr" && property.localName === "jc") continue;
          if (["mPr", "eqArrPr"].includes(properties ?? "") &&
            ["baseJc", "plcHide", "rSp", "rSpRule", "cGp", "cGpRule", "cSp", "mcs", "maxDist", "objDist"].includes(property.localName)) continue;
          if (Object.hasOwn(settings, property.localName)) {
            if (property.children.length || property.content.some(token => (token.kind === "text" || token.kind === "cdata") && token.text.trim())) throw unsupported;
            const val = property.attributes.find(a => a.namespace === root.namespace && a.localName === "val");
            // A present limLoc without val defaults to under/over in either mode.
            settings[property.localName] = val?.value ?? (property.localName === "limLoc" ? "undOvr" : "1");
            continue;
          }
          throw unsupported;
        }
      } else {
        ctx.charge("retainedBytes", 8);
        result.push(child);
      }
    }
    return result;
  };
  const operands = (node: XmlElement, names: readonly string[], settings?: Record<string, string>): readonly XmlElement[] => {
    const values = contents(node, `${node.localName}Pr`, settings);
    if (values.length !== names.length || values.some((value, i) => value.localName !== names[i])) throw unsupported;
    return values;
  };
  const flag = (value: string): boolean => {
    if (!["0", "1", "true", "false", "on", "off"].includes(value)) throw unsupported;
    return ["1", "true", "on"].includes(value);
  };
  const delimiter = (value: string): string => {
    const delimiters: Record<string, string> = {"": ".", "(": "(", ")": ")", "[": "[", "]": "]", "{": "\\{", "}": "\\}",
      "|": "|", "‖": "\\Vert ", "⟨": "\\langle ", "⟩": "\\rangle ", "⌊": "\\lfloor ", "⌋": "\\rfloor ", "⌈": "\\lceil ", "⌉": "\\rceil "};
    if (!Object.hasOwn(delimiters, value)) throw unsupported;
    return delimiters[value]!;
  };
  try {
    const display = root.localName === "oMathPara";
    const equations = display ? contents(root, "oMathParaPr") : [root];
    if (!equations.length || equations.some(node => node.localName !== "oMath")) throw unsupported;
    const result: Inline[] = [];
    for (const equation of equations) {
      const pending: {value: XmlElement | string; depth: number}[] = [{value: equation, depth: 1}];
      const tokens: string[] = [];
      let length = 0;
      const append = (text: string) => {
        ctx.bound("text", length += text.length);
        ctx.charge("retainedBytes", text.length * 2 + 8);
        tokens.push(text);
      };
      while (pending.length) {
        await ctx.cooperate();
        const {value, depth} = pending.pop()!;
        if (typeof value === "string") {
          append(value);
          continue;
        }
        current = value;
        ctx.bound("depth", depth);
        let parts: readonly (XmlElement | string)[];
        switch (value.localName) {
          case "oMath": case "e": case "sup": case "sub": case "num": case "den": case "deg": case "lim": case "fName":
            parts = contents(value);
            break;
          case "r":
            parts = contents(value, "rPr");
            if (parts.some(part => typeof part !== "string" && part.localName !== "t")) throw unsupported;
            break;
          case "t": {
            if (value.children.length) throw unsupported;
            let characters = 0;
            for (const token of value.content) {
              if (token.kind !== "text" && token.kind !== "cdata") continue;
              for (const character of token.text) {
                ctx.checkpoint();
                const escaped = "{}_$%&#".includes(character) ? `\\${character}` : character === "\\" ? "\\backslash{}" :
                  character === "^" ? "\\textasciicircum{}" : character === "~" ? "\\textasciitilde{}" :
                  " \t\r\n".includes(character) ? "\\ " : character;
                append(escaped);
                if (++characters % 256 === 0) await ctx.cooperate(0);
              }
            }
            continue;
          }
          case "sSup": case "sSub": case "sSubSup": case "f": {
            const settings = value.localName === "f" ? {type: "bar"} : {};
            const names = value.localName === "f" ? ["num", "den"] : value.localName === "sSubSup" ? ["e", "sub", "sup"] : ["e", value.localName === "sSup" ? "sup" : "sub"];
            const args = operands(value, names, settings);
            if (settings.type && !["bar", "skw", "lin", "noBar"].includes(settings.type)) throw unsupported;
            parts = value.localName === "f" ? [settings.type === "noBar" ? "\\genfrac{}{}{0pt}{}{" : "\\frac{", args[0]!, "}{", args[1]!, "}"] :
              ["{", args[0]!, value.localName === "sSup" ? "}^{" : "}_{", args[1]!, "}",
                ...(value.localName === "sSubSup" ? ["^{", args[2]!, "}"] : [])];
            break;
          }
          case "rad": {
            const settings = {degHide: "0"};
            const args = operands(value, ["deg", "e"], settings);
            parts = flag(settings.degHide) || !contents(args[0]!).length ? ["\\sqrt{", args[1]!, "}"] :
              ["\\sqrt[{", args[0]!, "}]{", args[1]!, "}"];
            break;
          }
          case "m": case "eqArr": case "mr": {
            const rows = contents(value, `${value.localName}Pr`);
            const matrix = value.localName === "m", row = value.localName === "mr";
            if (!rows.length || rows.some(item => item.localName !== (matrix ? "mr" : "e"))) throw unsupported;
            if (matrix) {
              let columns = 0;
              for (const item of rows) {
                const cells = contents(item);
                if (!cells.length || cells.some(cell => cell.localName !== "e") || (columns && columns !== cells.length)) throw unsupported;
                columns = cells.length;
              }
            }
            const environment = matrix ? "matrix" : "gathered";
            parts = [...(row ? [] : [`\\begin{${environment}}`]),
              ...rows.flatMap((item, i) => i ? [row ? " & " : " \\\\ ", item] : [item]),
              ...(row ? [] : [`\\end{${environment}}`])];
            break;
          }
          case "d": {
            const settings = {begChr: "(", endChr: ")", sepChr: "|", grow: "1", shp: "centered"};
            const args = contents(value, "dPr", settings);
            if (!args.length || args.some(arg => arg.localName !== "e")) throw unsupported;
            flag(settings.grow);
            if (!["centered", "match"].includes(settings.shp)) throw unsupported;
            parts = [`\\left${delimiter(settings.begChr)}`,
              ...args.flatMap((arg, i) => i ? [`\\middle${delimiter(settings.sepChr)}`, arg] : [arg]),
              `\\right${delimiter(settings.endChr)}`];
            break;
          }
          case "nary": {
            const settings = {chr: "∫", limLoc: display ? "undOvr" : "subSup", subHide: "0", supHide: "0", grow: "1"};
            const args = operands(value, ["sub", "sup", "e"], settings);
            const operators: Record<string, string> = {"∫": "int", "∬": "iint", "∭": "iiint", "∮": "oint", "∑": "sum", "∏": "prod", "∐": "coprod", "⋃": "bigcup", "⋂": "bigcap", "⋁": "bigvee", "⋀": "bigwedge", "⨁": "bigoplus", "⨂": "bigotimes", "⨀": "bigodot"};
            if (!Object.hasOwn(operators, settings.chr) || !["subSup", "undOvr"].includes(settings.limLoc)) throw unsupported;
            flag(settings.grow);
            parts = [`\\${operators[settings.chr]}${settings.limLoc === "undOvr" ? "\\limits" : "\\nolimits"}`,
              ...(flag(settings.subHide) ? [] : ["_{", args[0]!, "}"]),
              ...(flag(settings.supHide) ? [] : ["^{", args[1]!, "}"]), "{", args[2]!, "}"];
            break;
          }
          case "acc": case "bar": case "groupChr": {
            const settings = value.localName === "acc" ? {chr: "̂"} : value.localName === "bar" ? {pos: "bot"} : {chr: "⏟", pos: "bot", vertJc: "top"};
            const args = operands(value, ["e"], settings);
            let command: string;
            if (value.localName === "bar") {
              if (!["top", "bot"].includes(settings.pos!)) throw unsupported;
              command = settings.pos === "top" ? "overline" : "underline";
            } else if (value.localName === "groupChr") {
              if (!["top", "bot"].includes(settings.pos!) || !["top", "bot"].includes(settings.vertJc!)) throw unsupported;
              if (settings.chr !== (settings.pos === "top" ? "⏞" : "⏟")) throw unsupported;
              command = settings.pos === "top" ? "overbrace" : "underbrace";
            } else {
              const accents: Record<string, string> = {"̂": "hat", "^": "hat", "̅": "bar", "¯": "bar", "̃": "tilde", "~": "tilde", "̇": "dot", "̈": "ddot", "⃛": "dddot", "⃗": "vec", "→": "vec", "̆": "breve", "̌": "check", "́": "acute", "̀": "grave"};
              if (!Object.hasOwn(accents, settings.chr!)) throw unsupported;
              command = accents[settings.chr!]!;
            }
            parts = [`\\${command}{`, args[0]!, "}"];
            break;
          }
          case "limLow": case "limUpp": {
            const args = operands(value, ["e", "lim"]);
            parts = [value.localName === "limLow" ? "\\underset{" : "\\overset{", args[1]!, "}{", args[0]!, "}"];
            break;
          }
          case "func": {
            const args = operands(value, ["fName", "e"]);
            parts = ["\\operatorname{", args[0]!, "}{", args[1]!, "}"];
            break;
          }
          case "sPre": {
            const args = operands(value, ["sub", "sup", "e"]);
            parts = ["{}_{", args[0]!, "}^{", args[1]!, "}{", args[2]!, "}"];
            break;
          }
          default: throw unsupported;
        }
        ctx.charge("retainedBytes", parts.length * 24);
        for (let i = parts.length - 1; i >= 0; i--) pending.push({value: parts[i]!, depth: depth + 1});
      }
      ctx.charge("retainedBytes", length * 2 + 64);
      result.push({t: "Math", c: [display ? "DisplayMath" : "InlineMath", tokens.join("")]});
    }
    return result;
  } catch (error) {
    if (error !== unsupported) throw error;
    ctx.report({code: "W_PRESENTATION_LOSS", operation: "read", format: "docx",
      message: `Unsupported or malformed DOCX OMML ${current.localName}; equation omitted`});
    return [];
  }
}
