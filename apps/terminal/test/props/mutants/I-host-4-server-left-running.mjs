// I-host-4: closing leaves the owned server running.
// Run: node scripts/mutant.mjs test/props/mutants/I-host-4-server-left-running.mjs test/props/host.invariants.test.ts
export default [
  { file: "src/host.ts", find: "        await terminateChild(this.#child, this.#timeouts.shutdownMs);\n", replace: "" },
];
