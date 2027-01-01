import type { GraphLayout, LayoutCluster, LayoutNode, Point } from "@poe-code/graphviz-ast";

/** Separate whole cluster frames after force/radial positioning, before rerouting. */
export function clusterPositions(graph: GraphLayout, checkBudget?: () => void): Point[] {
  const { nodes, clusters } = graph;
  const byId = new Map(nodes.map(node => [node.id, node]));
  const frames = new Map<LayoutCluster, LayoutCluster[]>();
  const separate = (members: LayoutNode[], children: LayoutCluster[]) => {
    if (!children.length) return;
    const contained = new Set(children.flatMap(child => child.nodes));
    const items = [
      ...children.map(child => ({
        x: child.x, y: child.y, width: child.width, height: child.height,
        points: [...child.nodes.map(id => byId.get(id)!), ...frames.get(child)!]
      })),
      ...members.filter(node => !contained.has(node.id)).map(node => ({
        x: node.x - node.width / 2, y: node.y - node.height / 2,
        width: node.width, height: node.height, points: [node]
      }))
    ].sort((a, b) => a.x - b.x);
    for (let i = 0; i < items.length; i++) {
      const item = items[i]!, start = item.x;
      for (let j = 0; j < i; j++) {
        checkBudget?.();
        const previous = items[j]!;
        if (item.y < previous.y + previous.height && item.y + item.height > previous.y &&
            item.x < previous.x + previous.width)
          item.x = previous.x + previous.width + 8;
      }
      const shift = item.x - start;
      if (shift) for (const point of item.points) {
        checkBudget?.();
        point.x += shift;
      }
    }
  };
  // Descendants precede parents. Horizontal moves retain every title's vertical clearance.
  for (const cluster of clusters) {
    checkBudget?.();
    const members = cluster.nodes.map(id => byId.get(id)!);
    const children = clusters.filter(child => child.parent === cluster.id);
    separate(members, children);
    const margin = Number(cluster.attributes.margin ?? 8);
    cluster.width = Math.max(cluster.width,
      ...members.map(node => node.x + node.width / 2 - cluster.x +
        (Number.isFinite(margin) && margin >= 0 ? margin : 8)),
      ...children.map(child => child.x + child.width - cluster.x + 8));
    frames.set(cluster, [cluster, ...children.flatMap(child => frames.get(child)!)]);
  }
  separate(nodes, clusters.filter(cluster => !cluster.parent));
  return nodes.map(node => ({ x: node.x, y: node.y }));
}
