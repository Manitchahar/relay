// B26: assistant rows are laid out wider than the terminal.
// Run: node scripts/mutant.mjs test/props/mutants/B26-assistant-rows-too-wide.mjs test/props/layout.prop.test.ts
export default [
  { file: "src/ui/layout.ts", find: "    const firstAvail = Math.max(1, width - displayWidth(leadPrefix));\n    const contAvail = Math.max(1, width - displayWidth(contPrefix));\n    const rendered = renderMarkdown(line.text, {", replace: "    const firstAvail = Math.max(1, width + 20 - displayWidth(leadPrefix));\n    const contAvail = Math.max(1, width + 20 - displayWidth(contPrefix));\n    const rendered = renderMarkdown(line.text, {" },
];
