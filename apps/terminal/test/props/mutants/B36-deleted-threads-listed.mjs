// B36: deleted threads are listed again (pre-fcb3b9e).
// Run: node scripts/mutant.mjs test/props/mutants/B36-deleted-threads-listed.mjs test/props/turns.prop.test.ts
export default [
  { file: "src/turns.ts", find: "(!t.archivedAt && !t.deletedAt && isListedThreadLineage(t.lineage))", replace: "(!t.archivedAt && isListedThreadLineage(t.lineage))" },
];
