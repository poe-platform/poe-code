import {PandocError} from "./errors.js";
import {parseStrictJson} from "./strict-json.js";
import {commonmarkReader} from "./commonmark.js";
import commonmark from "./formats/commonmark.js";
import {writeMarkdown} from "./markdown-writer.js";
import type {Block, MetaValue} from "./ast-types.js";
import type {ReaderCapability, WriterCapability} from "./types.js";

export const ipynbReader: ReaderCapability = {
  format: "ipynb",
  async read(input, context) {
    const fail = (message: string): never => {throw new PandocError("E_PARSE", context.operation ?? "read", message, "ipynb");};
    const object = (value: unknown): Record<string, unknown> => {
      if (!value || typeof value !== "object" || Array.isArray(value)) return fail("Expected notebook object");
      return value as Record<string, unknown>;
    };
    const source = (value: unknown): string => {
      if (typeof value === "string") return value;
      if (!Array.isArray(value) || value.some(part => typeof part !== "string")) return fail("Expected notebook source string or string array");
      const text = value.join(""); context.charge("retainedBytes", text.length * 2); return text;
    };
    const root = object(await parseStrictJson(input.text ?? await context.decodeUtf8([input.bytes]), context, (_offset, message) => fail(message)));
    if (root.nbformat !== 4 || !Array.isArray(root.cells)) fail("Expected notebook format 4 cells");
    const metadata = object(root.metadata), kernel = metadata.kernelspec === undefined ? {} : object(metadata.kernelspec);
    const language = typeof kernel.language === "string" ? kernel.language : "";
    const blocks: Block[] = [];
    for (const entry of root.cells as unknown[]) {
      await context.cooperate(); const cell = object(entry), text = source(cell.source);
      const attributes = object(cell.metadata);
      const id = typeof cell.id === "string" ? cell.id : "";
      const contents: Block[] = [];
      if (cell.cell_type === "markdown") {
        if (cell.attachments && Object.keys(object(cell.attachments)).length) throw new PandocError("E_UNSUPPORTED_FEATURE", context.operation ?? "read", "Notebook attachments require an explicit resource binding", "ipynb");
        contents.push(...(await commonmarkReader.read({...input, text}, context)).blocks);
      } else if (cell.cell_type === "code") {
        contents.push({t: "CodeBlock", c: [["", language ? [language] : [], []], text]});
        if (!Array.isArray(cell.outputs)) fail("Expected code cell outputs");
        for (const entry of cell.outputs as unknown[]) {
          const output = object(entry); await context.cooperate();
          if (output.output_type === "stream") contents.push({t: "CodeBlock", c: [["", ["output", "stream", typeof output.name === "string" ? output.name : "stdout"], []], source(output.text)]});
          else if (output.output_type === "execute_result" || output.output_type === "display_data") {
            const data = object(output.data);
            if (data["text/plain"] !== undefined) contents.push({t: "CodeBlock", c: [["", ["output", "execute_result"], []], source(data["text/plain"])]});
            else throw new PandocError("E_UNSUPPORTED_FEATURE", context.operation ?? "read", "Notebook output has no supported text representation", "ipynb");
          } else if (output.output_type === "error") contents.push({t: "CodeBlock", c: [["", ["output", "error"], []], source(output.traceback)]});
          else fail("Unknown notebook output type");
        }
      } else if (cell.cell_type === "raw") {
        const format = typeof attributes.format === "string" ? attributes.format : "";
        contents.push({t: "RawBlock", c: [format, text]});
      } else fail("Unknown notebook cell type");
      // Markdown-only notebooks remain ordinary documents. Code/raw cells keep
      // cell boundaries so a later notebook writer can preserve their role.
      if (cell.cell_type === "markdown") blocks.push(...contents);
      else blocks.push({t: "Div", c: [[id, ["cell", String(cell.cell_type)], cell.execution_count === null || typeof cell.execution_count === "number" ? [["execution_count", String(cell.execution_count)]] : []], contents]});
    }
    const meta = async (value: unknown): Promise<MetaValue> => {
      await context.cooperate();
      if (typeof value === "boolean") return {t: "MetaBool", c: value};
      if (Array.isArray(value)) {const items: MetaValue[] = []; for (const item of value) items.push(await meta(item)); return {t: "MetaList", c: items};}
      if (value && typeof value === "object") {const values: Record<string, MetaValue> = {}; for (const [key, item] of Object.entries(value)) Object.defineProperty(values, key, {value: await meta(item), enumerable: true}); return {t: "MetaMap", c: values};}
      return {t: "MetaString", c: String(value ?? "")};
    };
    return {blocks, metadata: {jupyter: await meta(metadata)}, resources: []};
  }
};

export const ipynbWriter: WriterCapability = {
  format: "ipynb", math: "source",
  async write(document, context) {
    const cells: Record<string, unknown>[] = [];
    let prose: Block[] = [];
    const markdown = async (): Promise<void> => {
      if (!prose.length) return;
      const result = await writeMarkdown({...document, blocks: prose, metadata: {}}, Object.assign(Object.create(context) as typeof context, {standalone: false}), {descriptor: commonmark, extensions: commonmark.extensions});
      if (result.kind !== "text") throw new Error("Expected Markdown");
      cells.push({cell_type: "markdown", id: String(cells.length), metadata: {}, source: [result.text]}); prose = [];
    };
    for (const block of document.blocks) {
      await context.cooperate();
      const cell = block.t === "Div" && block.c[0][1].includes("cell") ? block.c : undefined;
      const code = cell?.[1][0] ?? block;
      if (code.t !== "CodeBlock" && code.t !== "RawBlock") {prose.push(block); continue;}
      await markdown();
      if (code.t === "RawBlock") cells.push({cell_type: "raw", id: cell?.[0][0] || String(cells.length), metadata: {format: code.c[0]}, source: [code.c[1]]});
      else {
        const outputs: Record<string, unknown>[] = [];
        for (const output of cell?.[1].slice(1) ?? []) {
          if (output.t !== "CodeBlock" || !output.c[0][1].includes("output")) throw new PandocError("E_UNSUPPORTED_FEATURE", context.operation ?? "write", "Unsupported notebook cell output", "ipynb");
          outputs.push(output.c[0][1].includes("stream") ? {output_type: "stream", name: output.c[0][1].includes("stderr") ? "stderr" : "stdout", text: [output.c[1]]} : {output_type: "display_data", metadata: {}, data: {"text/plain": [output.c[1]]}});
        }
        const count = cell?.[0][2].find(([key]) => key === "execution_count")?.[1];
        cells.push({cell_type: "code", id: cell?.[0][0] || String(cells.length), metadata: {}, execution_count: count === undefined || count === "null" ? null : Number(count), source: [code.c[1]], outputs});
      }
    }
    await markdown();
    const metadata = async (value: MetaValue): Promise<unknown> => {
      await context.cooperate();
      if (value.t === "MetaMap") {const map: Record<string, unknown> = {}; for (const [key, item] of Object.entries(value.c)) Object.defineProperty(map, key, {value: await metadata(item), enumerable: true}); return map;}
      if (value.t === "MetaList") {const items: unknown[] = []; for (const item of value.c) items.push(await metadata(item)); return items;}
      if (value.t === "MetaString" || value.t === "MetaBool") return value.c;
      throw new PandocError("E_UNSUPPORTED_FEATURE", context.operation ?? "write", "Notebook metadata must contain JSON values", "ipynb");
    };
    const jupyter = document.metadata.jupyter;
    const text = JSON.stringify({nbformat: 4, nbformat_minor: 5, metadata: jupyter ? await metadata(jupyter) : {}, cells}, null, 1) + "\n";
    context.charge("retainedBytes", text.length * 2); context.bound("outputBytes", new TextEncoder().encode(text).length);
    return {kind: "text", text};
  }
};
