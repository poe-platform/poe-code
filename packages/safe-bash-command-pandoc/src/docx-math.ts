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
  const contents = (node: XmlElement, properties?: string): readonly XmlElement[] => {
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
          if (properties === "fPr" && property.localName === "type" && property.attributes.some(a =>
            a.namespace === root.namespace && a.localName === "val" && ["bar", "skw", "lin"].includes(a.value))) continue;
          throw unsupported;
        }
      } else {
        ctx.charge("retainedBytes", 8);
        result.push(child);
      }
    }
    return result;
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
          case "oMath": case "e": case "sup": case "sub": case "num": case "den":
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
            const operands = contents(value, `${value.localName}Pr`);
            const names = value.localName === "f" ? ["num", "den"] : value.localName === "sSubSup" ? ["e", "sub", "sup"] : ["e", value.localName === "sSup" ? "sup" : "sub"];
            if (operands.length !== names.length || operands.some((operand, i) => operand.localName !== names[i])) throw unsupported;
            parts = value.localName === "f" ? ["\\frac{", operands[0]!, "}{", operands[1]!, "}"] :
              ["{", operands[0]!, value.localName === "sSup" ? "}^{" : "}_{", operands[1]!, "}",
                ...(value.localName === "sSubSup" ? ["^{", operands[2]!, "}"] : [])];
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
