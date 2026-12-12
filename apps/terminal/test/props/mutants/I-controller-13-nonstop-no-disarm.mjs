// act() no longer disarms the armed Esc stop on non-stop intents, so an old arm interrupts on the next single Esc.
// Run: node scripts/mutant.mjs test/props/mutants/I-controller-13-nonstop-no-disarm.mjs test/props/check-controller.test.ts
export default [{
  file: "src/controller.ts",
  find: "    if (intent.type !== \"stop\") disarm();",
  replace: "    // mutant: non-stop intents no longer disarm",
}];
