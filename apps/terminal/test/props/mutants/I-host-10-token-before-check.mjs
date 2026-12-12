// I-host-10: an access token is made before the server is checked.
// Run: node scripts/mutant.mjs test/props/mutants/I-host-10-token-before-check.mjs test/props/host.invariants.test.ts
export default [
  { file: "src/host.ts", find: "      state = await readRuntimeState(this.home);\n      descriptor =", replace: "      state = await readRuntimeState(this.home);\n      await issueToken(this.#exe, this.home, this.#cwd, this.#env, this.#timeouts.tokenMs);\n      descriptor =" },
];
