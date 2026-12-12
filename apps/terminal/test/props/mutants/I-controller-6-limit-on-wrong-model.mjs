// The status says a limit is reached for a model that still works.
// Run: node scripts/mutant.mjs test/props/mutants/I-controller-6-limit-on-wrong-model.mjs test/props/controller.invariants.test.ts
export default [{ file: "src/controller.ts", find: "if (!sel || !(h?.limited || (d.limited && same(sel, d.selection)))) return undefined;", replace: "if (!sel || !(h?.limited || (d.limited && d.selection?.instanceId === sel.instanceId))) return undefined;" }];
