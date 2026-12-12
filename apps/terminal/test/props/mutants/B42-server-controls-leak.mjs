// B42: server text is passed into display data without stripping terminal controls.
// Run: node scripts/mutant.mjs test/props/mutants/B42-server-controls-leak.mjs test/props/turns.prop.test.ts
export default [
  { file: "src/turns.ts", find: "const clean = (s: string) => s.replace(/\\r\\n?/g, \"\\n\").replace(ANSI, \"\").replace(CONTROL, \"\");", replace: "const clean = (s: string) => s;" },
];
