// B19: .cmd/.bat/.ps1 candidates are spawned directly instead of refused.
// Run: node scripts/mutant.mjs test/props/mutants/B19-shim-spawned-directly.mjs test/props/host.prop.test.ts
export default [
  { file: "src/host.ts", find: "  if (ext === \".bat\" || ext === \".cmd\" || ext === \".ps1\") {\n    return {\n      reject:\n        \"batch/PowerShell shims are refused (we never use a shell); select the signed t3.exe instead\",\n    };\n  }", replace: "  if (ext === \".bat\" || ext === \".cmd\" || ext === \".ps1\") {\n    return { command: filePath, prefixArgs: [], displayPath: filePath };\n  }" },
];
