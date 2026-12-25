/* Runs the server on your own computer: node serve.js [port] [folder]
   It needs nothing but Node. Only programs on this computer can reach it. */

import { createServer } from "node:http";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { createApp } from "./src/app.js";
import { loadPortfolio, report } from "./src/load.js";

const LOCAL = ["localhost", "127.0.0.1", "[::1]"];

/* A web page can point its own name at 127.0.0.1 and talk to servers on your
   computer that way. Its name still shows up here, so it is turned away. */
function isLocal(address) {
  try {
    return LOCAL.includes(new URL(address).hostname);
  } catch {
    return false;
  }
}

export function serve(app, port) {
  const server = createServer(async (req, res) => {
    const { host = "", origin } = req.headers;
    if (!isLocal(`http://${host}`) || (origin !== undefined && !isLocal(origin))) {
      res.writeHead(403, { "content-type": "text/plain" }).end("This server only answers programs on this computer.\n");
      return;
    }
    const hasBody = req.method !== "GET" && req.method !== "HEAD";
    const response = await app(
      new Request(new URL(req.url, `http://${host}`), {
        method: req.method,
        headers: Object.entries(req.headers).map(([key, value]) => [key, String(value)]),
        ...(hasBody ? { body: Readable.toWeb(req), duplex: "half" } : {}),
      }),
    );
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  });
  return new Promise((done, failed) => {
    server.once("error", failed);
    server.listen(port, "127.0.0.1", () => done(server));
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.argv[2] || 8765);
  const loaded = loadPortfolio(process.argv[3] || fileURLToPath(new URL("portfolio", import.meta.url)));
  console.log(report(loaded));
  if (loaded.problems.length) process.exit(1);
  try {
    await serve(createApp(loaded.portfolio), port);
  } catch (error) {
    console.error(error.code === "EADDRINUSE" ? `Port ${port} is taken. Try another one: node serve.js ${port + 1}` : error.message);
    process.exit(1);
  }
  console.log(
    `\nRunning at http://localhost:${port}/mcp\nConnect Claude Code from another window:\n\n` +
      `claude mcp add --transport http ${loaded.portfolio.server.name} http://localhost:${port}/mcp\n\n` +
      "It read the folder once. After a change, stop it with Ctrl+C and start it again.\n",
  );
}
