export type PathConcept = { key: string; name: string; mastery: string; importance: string; prerequisites: string[] };

/**
 * Order the concepts of a paper or a lecture so that every prerequisite comes before the concepts that need it
 * (a topological sort). Background concepts come first inside each level, core ideas last.
 */
export function learningPath(concepts: PathConcept[]) {
  const byKey = new Map(concepts.map((c) => [c.key, c]));
  const rank = { background: 0, supporting: 1, core: 2 } as Record<string, number>;
  const ordered: PathConcept[] = [];
  const state = new Map<string, "visiting" | "done">();
  const visit = (c: PathConcept) => {
    if (state.get(c.key)) return; // "visiting" means a cycle: skip the back edge
    state.set(c.key, "visiting");
    for (const p of c.prerequisites) {
      const pc = byKey.get(p);
      if (pc) visit(pc);
    }
    state.set(c.key, "done");
    ordered.push(c);
  };
  [...concepts].sort((a, b) => (rank[a.importance] ?? 1) - (rank[b.importance] ?? 1)).forEach(visit);
  return ordered.map((c) => c.key);
}
