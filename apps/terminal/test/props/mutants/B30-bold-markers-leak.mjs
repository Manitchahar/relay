// B30: bold text is rendered with its raw ** markers.
// Run: node scripts/mutant.mjs test/props/mutants/B30-bold-markers-leak.mjs test/props/markdown.prop.test.ts
export default [
  { file: "src/ui/markdown.ts", find: "        stack.push({ list: n.children, at: 0, style: { ...style, bold: true } });", replace: "        out.push({ text: \"**\", ...style });\n        stack.push({ list: n.children, at: 0, style: { ...style, bold: true }, after: { text: \"**\", ...style } });" },
];
