// B52: the download ignores the company's proxy setting.
// Run: node scripts/mutant.mjs test/props/mutants/B52-proxy-not-passed.mjs test/props/host.invariants.test.ts
export default [
  { file: "src/host.ts", find: "        NODE_USE_ENV_PROXY: \"1\",\n", replace: "" },
];
