import { assignAttributes, htmlIds, isHtmlId } from "./dot.js";
import type { LayoutOptions } from "./layout.js";
import type { Attributes, DotGraph, NodeRef, Statement, Subgraph } from "./dot.js";
export interface ModelNode {
  id: string;
  attributes: Attributes;
}
export interface ModelEdge {
  tail: NodeRef;
  head: NodeRef;
  attributes: Attributes;
}
export interface ModelCluster {
  id: string;
  attributes: Attributes;
  nodes: string[];
  parent?: string;
}
export interface RankGroup {
  rank: string;
  nodes: string[];
}
export interface GraphModel {
  attributes: Attributes;
  nodes: ModelNode[];
  edges: ModelEdge[];
  clusters: ModelCluster[];
  ranks: RankGroup[];
}

/** Resolve lexical defaults, implicit nodes, subgraph edge products and strict edges. */
export function resolveGraph(graph: DotGraph, options: LayoutOptions = {}): GraphModel {
  const nodes = new Map<string, ModelNode>();
  const edges: ModelEdge[] = [];
  const strictEdges = new Map<string, ModelEdge>();
  const clusters: ModelCluster[] = [];
  const ranks: RankGroup[] = [];
  interface Scope {
    graph: Attributes;
    node: Attributes;
    edge: Attributes;
    ids: Set<string>;
    children: Map<string, Scope>;
    cluster?: string;
  }
  const resolved: { sub: Subgraph; scope: Scope; parent?: string }[] = [];
  function walk(statements: Statement[], scope: Scope): void {
    const ids = scope.ids;
    const node = (ref: NodeRef, attributes: Attributes = {}) => {
      options.checkBudget?.();
      let existing = nodes.get(ref.id);
      if (!existing) {
        existing = { id: ref.id, attributes: { ...scope.node } };
        if (existing.attributes.label === undefined && isHtmlId(ref, "id", ref.id)) {
          existing.attributes.label = ref.id;
          existing.attributes[htmlIds] = { ...existing.attributes[htmlIds], label: ref.id };
        }
        nodes.set(ref.id, existing);
      }
      assignAttributes(existing.attributes, attributes);
      ids.add(ref.id);
      return ref;
    };
    const subgraph = (sub: Subgraph): Scope => {
      let nested = sub.id === undefined ? undefined : scope.children.get(sub.id);
      if (!nested) {
        const cluster = sub.id?.startsWith("cluster") ? sub.id : scope.cluster;
        nested = {
          graph: { ...scope.graph },
          node: { ...scope.node },
          edge: { ...scope.edge },
          ids: new Set(),
          children: new Map(),
          ...(cluster !== undefined ? { cluster } : {})
        };
        if (sub.id !== undefined) scope.children.set(sub.id, nested);
        walk(sub.statements, nested);
        resolved.push({
          sub,
          scope: nested,
          ...(scope.cluster !== undefined ? { parent: scope.cluster } : {})
        });
      } else walk(sub.statements, nested);
      for (const id of nested.ids) ids.add(id);
      return nested;
    };
    for (const statement of statements) {
      options.checkBudget?.();
      if (statement.kind === "attributes")
        assignAttributes(scope[statement.target], statement.attributes);
      else if (statement.kind === "node") node(statement.node, statement.attributes);
      else if (statement.kind === "subgraph") subgraph(statement);
      else {
        const endpoints = statement.endpoints
          .map((endpoint) => Array.isArray(endpoint)
            ? endpoint.map(ref => node(ref))
            : "kind" in endpoint ? subgraph(endpoint) : [node(endpoint)])
          .map<NodeRef[]>((endpoint) =>
            "ids" in endpoint ? [...endpoint.ids].map((id) => ({ id })) : endpoint
          );
        for (let i = 1; i < endpoints.length; i++)
          for (const tail of endpoints[i - 1]!)
            for (const head of endpoints[i]!) {
              options.checkBudget?.();
              const pair =
                graph.directed || tail.id <= head.id ? [tail.id, head.id] : [head.id, tail.id];
              const key = JSON.stringify(pair);
              const existing = strictEdges.get(key);
              if (graph.strict && existing) {
                const reversed = existing.tail.id !== tail.id;
                if (tail.port !== undefined || tail.compass !== undefined)
                  existing[reversed ? "head" : "tail"] = { ...tail };
                if (head.port !== undefined || head.compass !== undefined)
                  existing[reversed ? "tail" : "head"] = { ...head };
                assignAttributes(existing.attributes, statement.attributes);
                continue;
              }
              const edge = {
                tail: { ...tail },
                head: { ...head },
                attributes: assignAttributes({ ...scope.edge }, statement.attributes)
              };
              edges.push(edge);
              if (graph.strict) strictEdges.set(key, edge);
            }
      }
    }
  }
  const root: Scope = {
    graph: { bgcolor: "#ffffff", ...options.graph },
    node: { ...options.node },
    edge: { ...options.edge },
    ids: new Set(),
    children: new Map()
  };
  walk(graph.statements, root);
  for (const { sub, scope, parent } of resolved) {
    const ids = [...scope.ids];
    if (sub.id?.startsWith("cluster"))
      clusters.push({
        id: sub.id,
        attributes: scope.graph,
        nodes: ids,
        ...(parent !== undefined ? { parent } : {})
      });
    if (scope.graph.rank) ranks.push({ rank: scope.graph.rank, nodes: ids });
  }
  return { attributes: root.graph, nodes: [...nodes.values()], edges, clusters, ranks };
}
