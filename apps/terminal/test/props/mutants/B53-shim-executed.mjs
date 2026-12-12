// B53: a .cmd shim on the PATH is run.
// Run: node scripts/mutant.mjs test/props/mutants/B53-shim-executed.mjs test/props/host.invariants.test.ts
export default [
  { file: "src/host.ts", find: "  if (ext === \".bat\" || ext === \".cmd\" || ext === \".ps1\") {", replace: "  if (ext === \".bat\" || ext === \".cmd\") return { command: filePath, prefixArgs: [], displayPath: filePath };\n  if (ext === \".ps1\") {" },
];
