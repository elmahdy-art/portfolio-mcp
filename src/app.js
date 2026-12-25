/* One portfolio in, one web server out: a function that takes a Request and
   gives a Response. Cloudflare and Node both run it. */

import { createMcpServer } from "./mcp.js";
import { createPortfolio } from "./portfolio.js";

const plain = (text, status) =>
  new Response(text, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", "x-content-type-options": "nosniff" },
  });

export function createApp(portfolio) {
  const mcp = createMcpServer(createPortfolio(portfolio));
  const { name, title, description } = portfolio.server;

  return async function app(request) {
    const { pathname, origin } = new URL(request.url);
    /* Some clients put a slash at the end. */
    if (pathname === "/mcp" || pathname === "/mcp/") return mcp(request);
    if (pathname !== "/") return plain("Not found\n", 404);
    return plain(
      `${title}\n\n${description}\n\nThis address is for AI assistants. In Claude Code, for example:\n\n` +
        `claude mcp add --transport http ${name} ${origin}/mcp\n`,
      200,
    );
  };
}
