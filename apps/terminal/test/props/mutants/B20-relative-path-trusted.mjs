// B20: relative and project-local PATH entries are trusted for lookup.
// Run: node scripts/mutant.mjs test/props/mutants/B20-relative-path-trusted.mjs test/props/host.prop.test.ts
export default [
  { file: "src/host.ts", find: "    if (!entry || !path.isAbsolute(entry)) continue;\n    const resolvedEntry = path.resolve(entry);\n    if (isInsideOrEqual(resolvedEntry, cwd)) continue;", replace: "    const resolvedEntry = path.resolve(entry);" },
];
