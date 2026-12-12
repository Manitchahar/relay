// B5: close() keeps its listeners and select() keeps working after close, so the closed engine still notifies subscribers.
// Run: node scripts/mutant.mjs test/props/mutants/B5-close-select-still-works.mjs test/props/connection.prop.test.ts
export default [
  { file: "src/t3/connect.ts", find: "        listeners.clear();", replace: "        // listeners kept after close" },
  { file: "src/t3/connect.ts", find: "      if (closed || threadId === selectedThreadId) return;", replace: "      if (threadId === selectedThreadId) return;" },
];
