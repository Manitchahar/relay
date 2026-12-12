// I-turns-18: command() emits "acceptForSession" on allow:true (compiles under tsc, caught only by runtime test).
// Run: node scripts/mutant.mjs test/props/mutants/I-turns-18-accept-for-session.mjs test/props/check-ui.test.ts
export default [
  {
    file: "src/turns.ts",
    find: "decision: input.allow ? \"accept\" : \"decline\",",
    replace: "decision: input.allow ? \"acceptForSession\" : \"decline\",",
  },
];
