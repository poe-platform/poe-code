import type { ByteSource } from "safe-bash-contracts/io";
import type { Arguments } from "./argv.js";
import { Budget, XanError } from "./budget.js";
import { cellText, decimalNumber, emitted, textRow } from "./cells.js";
import type { InputScope } from "./io.js";
import { parseSelection, resolveSelection } from "./selector.js";
import { boundedSort } from "./sort.js";
import type { Writer } from "./writer.js";

export async function* relationRows(args: Arguments, scope: InputScope, budget: Budget, writer: Writer): ByteSource {
  const scanner = scope.open(args.inputs[0]!, args), header = await scanner.next();
  if (!header) return;
  scope.own(header.free);
  const options = args.options!, mode = args.operand!;
  let held = 0;
  const hold = (size: number): void => { budget.hold(size); held += size; };
  scope.own(() => { budget.release(held); held = 0; });
  hold(header.cells.reduce((size, cell) => size + cell.decoded.length * 2 + 64, 0));
  const names = header.cells.map((cell, index) => args.noHeaders ? String(index) : cellText(cell.decoded.view(), budget));
  const select = async (selection: string): Promise<number[]> => resolveSelection(await parseSelection(selection, budget), header.cells.map(cell => cell.decoded.view()), args.noHeaders, budget);
  const one = async (selection: string): Promise<number> => {
    const selected = await select(selection);
    if (selected.length !== 1) throw new XanError("expected one column");
    return selected[0]!;
  };
  const number = (text: string): number => {
    const value = decimalNumber(text, budget);
    if (value === undefined) throw new XanError("expected a finite numeric value");
    return value;
  };
  const rows: string[][] = [];
  let current = args.noHeaders ? header : await scanner.next();
  try {
    while (current) {
      if (current.width !== header.width) throw new XanError("inconsistent field count");
      hold(current.cells.reduce((size, cell) => size + cell.decoded.length * 2 + 32, 32));
      rows.push(current.cells.map(cell => cellText(cell.decoded.view(), budget)));
      current.free(); current = await scanner.next();
    }
  } finally { current?.free(); await scanner.close(); }
  if (args.command === "vocab") {
    if (!["corpus", "doc", "token"].includes(mode)) throw new XanError("supported vocab modes: corpus, doc, token");
    if (options.has("implode") && !options.has("doc")) throw new XanError("--implode requires --doc");
    const column = await one(options.get("token") ?? (options.has("implode") ? "token" : "tokens"));
    const selected = options.has("doc") ? await select(options.get("doc")!) : [];
    const separator = options.get("sep") ?? " ";
    if (!separator) throw new XanError("separator must not be empty");
    const docs = new Map<string, { keys: string[]; count: number; tokens: Map<string, number> }>();
    const vocabulary = new Map<string, { count: number; docs: number }>();
    let total = 0;
    for (let index = 0; index < rows.length; index++) {
      const row = rows[index]!, keys = selected.length ? selected.map(field => row[field]!) : [String(index)];
      const key = JSON.stringify(keys);
      budget.work(key.length + row[column]!.length);
      let doc = docs.get(key);
      if (!doc) { hold(key.length * 4 + 128); doc = { keys, count: 0, tokens: new Map() }; docs.set(key, doc); }
      const text = row[column]!;
      const temporary = text.length * 48 + 32; budget.hold(temporary);
      try {
        for (const token of options.has("implode") ? [text] : text.split(separator)) {
          budget.work(token.length + 1);
          if (!token) continue;
          const count = doc.tokens.get(token) ?? 0;
          if (!count) hold(token.length * 2 + 64);
          doc.tokens.set(token, count + 1); doc.count++; total++;
          let entry = vocabulary.get(token);
          if (!entry) { hold(token.length * 2 + 64); entry = { count: 0, docs: 0 }; vocabulary.set(token, entry); }
          entry.count++; if (!count) entry.docs++;
          const checkpoint = budget.checkpoint(); if (checkpoint) await checkpoint;
        }
      } finally { budget.release(temporary); }
    }
    if (mode === "corpus") {
      yield* textRow(["doc_count", "token_count", "distinct_token_count", "average_doc_len"], writer, budget);
      yield* textRow([String(docs.size), String(total), String(vocabulary.size), String(docs.size ? total / docs.size : 0)], writer, budget);
    } else if (mode === "doc") {
      yield* textRow([...(selected.length ? selected.map(field => names[field]!) : ["doc"]), "token_count", "distinct_token_count"], writer, budget);
      for (const doc of docs.values()) yield* textRow([...doc.keys, String(doc.count), String(doc.tokens.size)], writer, budget);
    } else {
      yield* textRow(["token", "gf", "df", "df_ratio", "idf", "gfidf", "pigeon"], writer, budget);
      for (const [token, entry] of vocabulary) yield* textRow([token, String(entry.count), String(entry.docs), String(entry.docs / docs.size), String(Math.log(docs.size / entry.docs)), String(entry.count * docs.size / entry.docs), String(docs.size * (1 - (1 - 1 / docs.size) ** entry.count) / entry.docs)], writer, budget);
    }
    return;
  }
  if (args.command === "matrix" && mode === "corr") {
    const columns = await select(args.selection);
    budget.bound("maxColumns", columns.length + 1); hold(columns.length * 64);
    yield* textRow(["", ...columns.map(index => names[index]!)], writer, budget);
    for (const left of columns) {
      const values = [names[left]!];
      for (const right of columns) {
        if (left === right) { values.push(options.has("fill-diagonal") ? "1" : ""); continue; }
        let count = 0, meanX = 0, meanY = 0, xx = 0, yy = 0, xy = 0;
        for (const row of rows) {
          budget.work(); if (!row[left] || !row[right]) continue;
          const x = number(row[left]!), y = number(row[right]!); count++;
          const dx = x - meanX, dy = y - meanY; meanX += dx / count; meanY += dy / count;
          xx += dx * (x - meanX); yy += dy * (y - meanY); xy += dx * (y - meanY);
          const checkpoint = budget.checkpoint(); if (checkpoint) await checkpoint;
        }
        values.push(count > 1 && xx > 0 && yy > 0 ? String(xy / Math.sqrt(xx * yy)) : "");
      }
      yield* textRow(values, writer, budget);
    }
    return;
  }
  const left = await one(args.selection);
  const right = args.command === "network" && mode === "nodelist" ? undefined : await one(args.rightSelection!);
  if (args.command === "matrix") {
    if (mode !== "count" && mode !== "adj") throw new XanError("supported matrix modes: count, adj, corr");
    const weight = options.has("weight") ? await one(options.get("weight")!) : undefined;
    const x = new Set<string>(), y = mode === "adj" ? x : new Set<string>();
    const cells = new Map<string, Map<string, number>>();
    const add = (a: string, b: string, value: number): void => {
      budget.work(a.length + b.length + 1);
      if (!x.has(a)) { hold(a.length * 2 + 64); x.add(a); }
      if (!y.has(b)) { hold(b.length * 2 + 64); y.add(b); }
      let column = cells.get(a);
      if (!column) { hold(a.length * 2 + 64); column = new Map(); cells.set(a, column); }
      if (!column.has(b)) hold(b.length * 2 + 64);
      const sum = (column.get(b) ?? 0) + value;
      if (!Number.isFinite(sum)) throw new XanError("non-finite matrix weight");
      column.set(b, sum);
    };
    for (const row of rows) {
      const value = weight === undefined ? 1 : number(row[weight]!);
      add(row[left]!, row[right!]!, value);
      if (options.has("undirected") && row[left] !== row[right!]) add(row[right!]!, row[left]!, value);
      const checkpoint = budget.checkpoint(); if (checkpoint) await checkpoint;
    }
    budget.bound("maxColumns", x.size + 1); hold((x.size + y.size) * 64);
    const xs = [...x], ys = [...y];
    if (options.has("undirected")) {
      const compare = (a: string, b: string): number => { budget.work(a.length + b.length); return a < b ? -1 : a > b ? 1 : 0; };
      await boundedSort(xs, 32, budget, compare); await boundedSort(ys, 32, budget, compare);
    }
    yield* textRow(["", ...xs], writer, budget);
    for (const b of ys) { budget.work(xs.length); yield* textRow([b, ...xs.map(a => cells.get(a)?.has(b) ? String(cells.get(a)!.get(b)) : "")], writer, budget); }
    return;
  }
  if (mode !== "edgelist" && mode !== "nodelist") throw new XanError("supported network modes: edgelist, nodelist");
  const format = options.get("format") ?? "json";
  if (format !== "json" && format !== "nodelist") throw new XanError("supported network formats: json, nodelist");
  const nodes = new Map<string, { key: string; attributes?: Record<string, string | number | boolean>; incoming: number; outgoing: number }>();
  const edges: { source: string; target: string; attributes?: Record<string, string | number | boolean> }[] = [];
  const pairs = new Set<string>();
  let loops = false, multi = false;
  const attributes = names.map((_, index) => index).filter(index => index !== left && index !== right);
  const numeric = attributes.map(column => rows.length > 0 && rows.every(row => decimalNumber(row[column]!, budget) !== undefined));
  for (const row of rows) {
    budget.work(header.width);
    for (const key of right === undefined ? [row[left]!] : [row[left]!, row[right]!]) if (!nodes.has(key)) {
      hold(key.length * 2 + 128); nodes.set(key, { key, incoming: 0, outgoing: 0 });
    }
    let values: Record<string, string | number | boolean> | undefined;
    if (attributes.length) {
      hold(attributes.reduce((size, index) => size + names[index]!.length * 2 + row[index]!.length * 2 + 64, 0));
      values = Object.fromEntries(attributes.map((column, index) => [names[column]!, numeric[index] ? Number(row[column]) : row[column]!]));
    }
    if (right === undefined) { if (values) nodes.get(row[left]!)!.attributes = values; }
    else {
      const source = row[left]!, target = row[right]!;
      const pair = JSON.stringify(options.has("undirected") && source > target ? [target, source] : [source, target]);
      if (pairs.has(pair)) multi = true; else { hold(pair.length * 2 + 64); pairs.add(pair); }
      if (source === target) loops = true;
      nodes.get(source)!.outgoing++; nodes.get(target)!.incoming++;
      hold(source.length * 2 + target.length * 2 + 96); edges.push({ source, target, ...(values ? { attributes: values } : {}) });
    }
    const checkpoint = budget.checkpoint(); if (checkpoint) await checkpoint;
  }
  if (format === "nodelist") {
    yield* textRow(["node", ...(options.has("degrees") ? options.has("undirected") ? ["degree"] : ["degree", "in_degree", "out_degree"] : [])], writer, budget);
    for (const node of nodes.values()) yield* textRow([node.key, ...(options.has("degrees") ? [String(node.incoming + node.outgoing), ...(options.has("undirected") ? [] : [String(node.incoming), String(node.outgoing)])] : [])], writer, budget);
  } else {
    hold(held * 6);
    const graph = { options: { allowSelfLoops: loops, multi, type: options.has("undirected") ? "undirected" : "directed" }, nodes: [...nodes.values()].map(({ key, attributes }) => ({ key, ...(attributes ? { attributes } : {}) })), edges };
    const output = JSON.stringify(graph, null, options.has("minify") ? undefined : 2);
    budget.work(output.length);
    yield* emitted(await writer.text(output + "\n"), budget);
  }
}
