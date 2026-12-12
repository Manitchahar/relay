// B34: transcript cache key joins fields with NUL bytes, so crafted labels collide with other lines (pre-3130bd3).
// Run: node scripts/mutant.mjs test/props/mutants/B34-cache-key-collision.mjs test/props/markdown.prop.test.ts
export default [
  { file: "src/ui/layout.ts", find: "  const labelPart = line.label === undefined ? \"-1:\" : `${line.label.length}:${line.label}`;\n  const contentKey = `${line.role.length}:${line.role}|${labelPart}|${width}|${compact ? 1 : 0}|${noColor ? 1 : 0}|${line.text}`;", replace: "  const contentKey = `${line.role}\\0${line.label ?? \"\"}\\0${width}\\0${compact ? 1 : 0}\\0${noColor ? 1 : 0}\\0${line.text}`;" },
];
