export type DependencyBlock = "dependency-cycle" | "dependency-missing";

interface PlanNode {
  readonly required: readonly string[];
  block?: DependencyBlock;
}

function reaches(start: string, target: string, nodes: ReadonlyMap<string, PlanNode>): boolean {
  const pending = [...(nodes.get(start)?.required ?? [])];
  const visited = new Set<string>();
  while (pending.length > 0) {
    const id = pending.pop();
    if (id === target) return true;
    if (!id || visited.has(id)) continue;
    visited.add(id);
    pending.push(...(nodes.get(id)?.required ?? []));
  }
  return false;
}

export function analyzeDependencies(nodes: ReadonlyMap<string, PlanNode>): void {
  // Cycle membership takes precedence over a direct or propagated missing edge.
  for (const [id, node] of nodes) if (reaches(id, id, nodes)) node.block = "dependency-cycle";
  let changed = true;
  while (changed) {
    changed = false;
    for (const node of nodes.values()) {
      if (node.block || !node.required.some((id) => !nodes.has(id) || nodes.get(id)?.block)) continue;
      node.block = "dependency-missing";
      changed = true;
    }
  }
}
