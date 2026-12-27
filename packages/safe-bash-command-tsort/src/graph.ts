import { TsortError, fileQuote, raw } from "./internal.js";
import { Lifecycle, Reader } from "./io.js";
import { yieldTurn } from "safe-bash-contracts/yield";

interface EdgePage { targets: Node[]; links: number[] }
interface Node { name: string; count: number; printed: boolean; top: number; link: Node | undefined }

export async function sort(reader: Reader, lifecycle: Lifecycle): Promise<number> {
  const { budget } = lifecycle;
  const nodes = new Map<string, Node>();
  // One-based links keep zero as the end of each adjacency list.
  const pages: EdgePage[] = [];
  const pageOf = (id: number) => pages[Math.floor((id - 1) / 4096)]!;
  const slot = (id: number) => (id - 1) % 4096;
  const nextEdge = (id: number) => pageOf(id).links[slot(id)]!;
  let tokens = 0, edges = 0, length = 0, nameLength = 0;
  let nul = false;
  let token: Uint8Array = new Uint8Array();
  let predecessor: Node | undefined;
  const admitToken = (): void => {
    budget.check(++tokens, budget.limits.maxTokens, "tokens");
    budget.charge(nameLength + 1);
    budget.retain(nameLength * 4);
    let name = "";
    if (nameLength <= 16) {
      for (let index = 0; index < nameLength; index++) name += String.fromCharCode(token[index]!);
    } else name = raw(token.subarray(0, nameLength));
    let node = nodes.get(name);
    if (!node) {
      budget.check(nodes.size + 1, budget.limits.maxNodes, "nodes");
      budget.retain(160);
      node = { name, count: 0, printed: false, top: 0, link: undefined };
      nodes.set(name, node);
    } else budget.retain(-nameLength * 4);
    if (!predecessor) predecessor = node;
    else {
      if (predecessor !== node) {
        budget.check(++edges, budget.limits.maxEdges, "edges");
        budget.retain(48);
        if (!slot(edges)) pages.push({ targets: [], links: [] });
        const page = pageOf(edges);
        page.targets.push(node);
        page.links.push(predecessor.top);
        predecessor.top = edges;
        node.count++;
      }
      predecessor = undefined;
    }
    length = 0;
    nameLength = 0;
    nul = false;
  };
  for (;;) {
    const r = reader.get(); const value = typeof r === "number" ? r : await r;
    if (value < 0 || value === 32 || value === 9 || value === 10) {
      if (length) admitToken();
      if (value < 0) break;
    } else {
      budget.check(++length, budget.limits.maxTokenBytes, "token bytes");
      if (value === 0) nul = true;
      if (!nul) {
        if (nameLength === token.length) {
          const capacity = Math.min(budget.limits.maxTokenBytes, Math.max(64, token.length * 2));
          budget.retain(capacity);
          budget.charge(token.length);
          const grown = new Uint8Array(capacity);
          grown.set(token);
          budget.retain(-token.length);
          token = grown;
        }
        token[nameLength++] = value;
      }
    }
  }
  budget.retain(-token.length);
  token = new Uint8Array();
  if (predecessor) throw new TsortError(`${fileQuote(reader.name, budget.context.env)}: input contains an odd number of tokens`);
  // Observe cancellation queued by EOF before ordering or publishing the graph.
  await yieldTurn(budget.signal);
  budget.retain(nodes.size * 16);
  let ordered = [...nodes.values()];
  let scratch = new Array<Node>(ordered.length);
  for (let width = 1; width < ordered.length; width *= 2) {
    for (let start = 0; start < ordered.length; start += width * 2) {
      const middle = Math.min(start + width, ordered.length), end = Math.min(start + width * 2, ordered.length);
      let left = start, right = middle;
      for (let offset = start; offset < end; offset++) {
        budget.charge();
        let useLeft = right === end;
        if (left < middle && right < end) {
          budget.charge(Math.min(ordered[left]!.name.length, ordered[right]!.name.length) + 1);
          useLeft = ordered[left]!.name < ordered[right]!.name;
        }
        scratch[offset] = left < middle && useLeft ? ordered[left++]! : ordered[right++]!;
        { const cp = budget.checkpointWork(); if (cp) await cp; }
      }
    }
    [ordered, scratch] = [scratch, ordered];
  }
  let remaining = ordered.length, status = 0, firstPending = 0;
  let firstScan = true;
  let ready: Node | undefined;
  while (remaining) {
    let head: Node | undefined, tail: Node | undefined;
    if (firstScan) {
      for (const node of ordered) {
        budget.charge();
        if (!node.printed && !node.count) {
          if (tail) tail.link = node; else head = node;
          tail = node;
          node.link = undefined;
        }
        { const cp = budget.checkpointWork(); if (cp) await cp; }
      }
      firstScan = false;
    } else {
      // Only the target of the removed cycle edge can become newly ready.
      // Retain the old full scan's work and cancellation boundaries.
      for (let skipped = ordered.length; skipped;) {
        skipped -= budget.chargeScan(skipped);
        { const cp = budget.checkpointWork(); if (cp) await cp; }
      }
      head = tail = ready;
      if (ready) ready.link = undefined;
    }
    ready = undefined;
    while (head) {
      const node: Node = head;
      budget.check(node.name.length + 1, budget.limits.maxOutputBytes, "output bytes");
      { const w = lifecycle.write(`${node.name}\n`); if (w) await w; }
      node.printed = true;
      remaining--;
      for (let edge = node.top; edge; edge = nextEdge(edge)) {
        budget.charge();
        const target = pageOf(edge).targets[slot(edge)]!;
        if (!--target.count) {
          tail!.link = target;
          tail = target;
          tail.link = undefined;
        }
        { const cp = budget.checkpointWork(); if (cp) await cp; }
      }
      head = node.link;
      node.link = undefined;
    }
    if (!remaining) break;
    while (ordered[firstPending]!.printed) firstPending++;
    status = 1;
    await lifecycle.write(`tsort: ${fileQuote(reader.name, budget.context.env)}: input contains a loop:\n`, true);
    let loop: Node | undefined;
    do {
      let found = false;
      for (let skipped = firstPending; skipped;) {
        skipped -= budget.chargeScan(skipped);
        { const cp = budget.checkpointWork(); if (cp) await cp; }
      }
      for (let index = firstPending; index < ordered.length; index++) {
        const node = ordered[index]!;
        budget.charge();
        { const cp = budget.checkpointWork(); if (cp) await cp; }
        if (!node.count) continue;
        if (!loop) { loop = node; continue; }
        let previous = 0;
        for (let edge = node.top; edge; edge = nextEdge(edge)) {
          budget.charge();
          { const cp = budget.checkpointWork(); if (cp) await cp; }
          const target = pageOf(edge).targets[slot(edge)]!;
          if (target === loop) {
            if (node.link) {
              while (loop) {
                budget.charge();
                const next: Node | undefined = loop.link;
                await lifecycle.write(`tsort: ${loop.name}\n`, true);
                if (loop === node) {
                  target.count--;
                  if (!target.count) ready = target;
                  if (previous) pageOf(previous).links[slot(previous)] = nextEdge(edge);
                  else node.top = nextEdge(edge);
                  break;
                }
                loop.link = undefined;
                loop = next;
              }
              while (loop) {
                budget.charge();
                const next: Node | undefined = loop.link;
                loop.link = undefined;
                loop = next;
                { const cp = budget.checkpointWork(); if (cp) await cp; }
              }
              found = true;
            } else { node.link = loop; loop = node; }
            break;
          }
          previous = edge;
        }
        if (found) break;
      }
    } while (loop);
  }
  await lifecycle.flush();
  return status;
}
