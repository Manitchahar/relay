// A request kind named like a built-in property ("toString") can be allowed.
// Run: node scripts/mutant.mjs test/props/mutants/I-turns-6-plain-obj.mjs test/props/check-ui.test.ts
export default [{ file: "src/turns.ts", find: "=== \"live\" && DECIDABLE.has(r.kind) && !mismatch", replace: "=== \"live\" && r.kind in { command: 1, \"file-read\": 1, \"file-change\": 1, \"mcp-elicitation\": 1, permission: 1 } && !mismatch" }];
