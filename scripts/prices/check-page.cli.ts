/**
 * @file Entry point of the pricing-page check (D-107). Holds no logic; see check-page.ts.
 */
import { main } from "./check-page.js";

process.exitCode = main(process.argv.slice(2), {
  today: new Date().toISOString().slice(0, 10),
  print: (line) => {
    console.log(line);
  },
});
