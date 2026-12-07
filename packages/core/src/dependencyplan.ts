interface PlanNode {
  readonly id: string;
  readonly required: readonly string[];
  readonly missing: boolean;
}

interface DependencyIssues {
  readonly cycles: ReadonlySet<string>;
  readonly blocked: ReadonlySet<string>;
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

function blockedNodes(nodes: ReadonlyMap<string, PlanNode>, cycles: ReadonlySet<string>): Set<string> {
  const blocked = new Set<string>();
  let changed = true;
  while (changed) {
    changed = false;
    for (const node of nodes.values()) {
      if (cycles.has(node.id) || blocked.has(node.id)) continue;
      const invalid = node.missing || node.required.some((id) => !nodes.has(id) || cycles.has(id) || blocked.has(id));
      if (!invalid) continue;
      blocked.add(node.id);
      changed = true;
    }
  }
  return blocked;
}

export function analyzeDependencies(entries: readonly PlanNode[]): DependencyIssues {
  const nodes = new Map(entries.map((node) => [node.id, node]));
  const cycles = new Set(entries.filter((node) => reaches(node.id, node.id, nodes)).map((node) => node.id));
  const blocked = blockedNodes(nodes, cycles);
  return { cycles, blocked };
}
