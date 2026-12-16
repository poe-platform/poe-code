import {parse, parseFragment, serialize, type DefaultTreeAdapterMap} from "parse5";
import type {Block} from "./ast-types.js";
import type {WriterCapability} from "./types.js";
import {writeHtml5} from "./html-writer.js";

export function slideWriter(format: string): WriterCapability {
  return {format, math: "source", async write(document, context) {
    const slides: Block[][] = []; let slide: Block[] = [];
    // Pandoc chooses the shallowest heading followed by content, or level 6.
    let level = 6;
    for (const [i, block] of document.blocks.entries()) if (block.t === "Header" && document.blocks[i + 1]?.t !== "Header") level = Math.min(level, block.c[0]);
    for (const block of document.blocks) {
      await context.cooperate();
      if (block.t === "HorizontalRule" || block.t === "Header" && block.c[0] <= level) {if (slide.length) slides.push(slide); slide = [];}
      if (block.t !== "HorizontalRule") slide.push(block);
    }
    if (slide.length) slides.push(slide);
    const output: Block[] = [];
    const sections = format === "revealjs" || format === "dzslides";
    for (const contents of slides) {
      const first = contents[0], id = first?.t === "Header" ? first.c[1][0] : "";
      const blocks = first?.t === "Header" ? [{...first, c: [first.c[0], ["", first.c[1][1], first.c[1][2]], first.c[2]]} as Block, ...contents.slice(1)] : contents;
      output.push({t: "Div", c: [[id, ["slide", ...sections ? [] : ["section"], "level" + level], []], blocks]});
    }
    const body = format === "revealjs" && context.standalone ? [{t: "Div", c: [["", ["reveal"], []], [{t: "Div", c: [["", ["slides"], []], output]}]]} as Block] : output;
    // Reuse HTML escaping, links, raw-content policy, metadata and limits.
    const result = await writeHtml5({...document, blocks: body}, context);
    if (result.kind !== "text" || !sections) return result;
    context.charge("retainedBytes", result.text.length * 4);
    const tree = context.standalone ? parse(result.text) : parseFragment(result.text);
    const visit = async (node: DefaultTreeAdapterMap["node"]): Promise<void> => {
      await context.cooperate();
      if ('tagName' in node && node.tagName === 'div' && node.attrs.some(attribute => attribute.name === 'class' && attribute.value.split(' ').includes('slide'))) {node.tagName = 'section'; node.nodeName = 'section';}
      if ('childNodes' in node) for (const child of node.childNodes) await visit(child);
    };
    await visit(tree);
    return {kind: "text", text: serialize(tree)};
  }};
}
