// B47: the demo engine keeps accepting commands after close.
// Run: node scripts/mutant.mjs test/props/mutants/B47-demo-works-after-close.mjs test/props/entry.prop.test.ts
export default [
  { file: "src/demo.ts", find: "    if (closed) throw new Error(\"demo engine is closed\");", replace: "    // closed check removed" },
];
