import type {AdapterContext} from "./types.js";
import {emptyText, type BackedText, type TextRange} from "./backed-text.js";
import type {RetainedRtfAst, RtfValue} from "./retained-rtf-ast.js";

/** Extract heading text without notes, raw markup, or link/format attributes. */
export async function retainedHeadingIdentifier(ast: RetainedRtfAst, inlines: RtfValue, context: AdapterContext, gfm = false) {
  const text = emptyText();
  await ast.walk(inlines, async (value, _depth, leaving) => {
    if (leaving) return;
    const name = await ast.name(value), content = await ast.content(value);
    if (name === "Note" || name === "RawInline") return false;
    if (name === "Space" || name === "SoftBreak" || name === "LineBreak") {
      await ast.text.append(text, await ast.text.from([" "])); return false;
    }
    if (name === "Str" || name === "Code" || name === "Math") {
      const source = name === "Str" ? content! : (await ast.at(content!, 1))!;
      await ast.text.append(text, await ast.text.from(ast.text.chunks(await ast.range(source))));
      return false;
    }
    if (name === "Link" || name === "Image" || name === "Span" || name === "Quoted" || name === "Cite") {
      return {descend: (await ast.at(content!, 1))!};
    }
  });
  return retainedTextIdentifier(ast.text, text, context, gfm);
}

export async function retainedTextIdentifier(backing: BackedText, text: TextRange, context: AdapterContext, gfm = false) {
  context.charge("retainedBytes", text.units * 4);
  let started = false;
  const id = await backing.from((async function* () {
    for await (const chunk of backing.unicodeChunks(text)) {
      let output = "";
      // Match Pandoc's non-contextual casing, retaining expansions such as İ.
      for (const scalar of chunk) for (const char of scalar.toLowerCase()) {
        if (!gfm && !started) {if (!/\p{L}/u.test(char)) continue; started = true;}
        if (/^[\p{L}\p{N}_-]$/u.test(char) || (gfm ? /\p{M}/u.test(char) : char === ".")) output += char;
        else if (/[\p{Zs}\t-\r]/u.test(char)) output += "-";
      }
      if (output) yield output;
    }
  })());
  return gfm || id.units ? id : backing.from(["section"]);
}
