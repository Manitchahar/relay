// B67: merely mentioning "quota demo" in a message starts that scene.
// Run: node scripts/mutant.mjs test/props/mutants/B67-scene-on-mention.mjs test/props/entry.invariants.test.ts
export default [
  { file: "src/demo.ts", find: "    const isQuota = scene === \"quota demo\";", replace: "    const isQuota = scene.includes(\"quota demo\");" },
];
