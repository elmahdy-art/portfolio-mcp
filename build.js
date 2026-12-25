/* Checks the portfolio folder and packs it into dist/portfolio.json, the one
   file the server on Cloudflare carries. wrangler runs this by itself. */

import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { loadPortfolio, report } from "./src/load.js";

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const loaded = loadPortfolio(process.argv[2] || here("portfolio"));

/* The old one goes first, so that nothing out of date is left when this stops. */
rmSync(here("dist/portfolio.json"), { force: true });
console.log(report(loaded));
if (loaded.problems.length) process.exit(1);
mkdirSync(here("dist"), { recursive: true });
writeFileSync(here("dist/portfolio.json"), JSON.stringify(loaded.portfolio));
