// Closing Help does not bring up the project picker that was waiting behind it.
// Run: node scripts/mutant.mjs test/props/mutants/I-controller-19-picker-lost-after-help.mjs test/props/check-controller.test.ts
export default [{ file: "src/controller.ts", find: "      if (!modal) offerProject(); // it waits while another dialog is open\n", replace: "" }];
