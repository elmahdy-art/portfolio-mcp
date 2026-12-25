/* The start file on Cloudflare Workers. build.js writes the JSON file below
   from the portfolio folder, and wrangler runs build.js by itself. */

import portfolio from "../dist/portfolio.json";
import { createApp } from "./app.js";

export default { fetch: createApp(portfolio) };
