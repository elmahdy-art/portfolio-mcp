/* The MCP side of the server: Streamable HTTP, JSON-RPC, read only, no login
   and no sessions. This file knows nothing about portfolios. Give it tools,
   resources and prompts and it answers two kinds of client at one address:

     new  protocol 2026-07-28. No handshake: every request carries its own
          version, and three headers have to repeat what the body says.
     old  protocols 2025-03-26 to 2025-11-25. The client says "initialize"
          first.

   The rules are from https://modelcontextprotocol.io/specification/2026-07-28 */

export const NEW_VERSIONS = ["2026-07-28"];
export const OLD_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];
const ALL_VERSIONS = [...NEW_VERSIONS, ...OLD_VERSIONS];

/* Small answers need small questions. These bound the work one request can cause. */
export const MAX_BODY = 65536;
export const MAX_BATCH = 20;

const META = "io.modelcontextprotocol/";
const CODE = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
  oldResourceNotFound: -32002,
  headerMismatch: -32020,
  unsupportedVersion: -32022,
};

/* How long a client may keep a list before it asks again: one hour. */
const CACHE = { ttlMs: 3600000, cacheScope: "public" };

const CAPABILITIES = {
  tools: { listChanged: false },
  resources: { subscribe: false, listChanged: false },
  prompts: { listChanged: false },
};

/* Everything here is public and nothing can be changed, so any web page may
   ask. A server with a login or with private data must not copy this. */
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST, OPTIONS",
  "access-control-allow-headers":
    "Content-Type, Accept, Authorization, MCP-Protocol-Version, Mcp-Session-Id, Mcp-Method, Mcp-Name, Last-Event-ID",
  "access-control-expose-headers": "MCP-Protocol-Version",
  "access-control-max-age": "86400",
};
const LOCKED_DOWN = {
  "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
  "x-frame-options": "DENY",
};

/* ------------------------------------------------------- answers of a tool */
export const asText = (text) => ({ content: [{ type: "text", text }], isError: false });
export const asData = (data) => ({ ...asText(JSON.stringify(data, null, 1)), structuredContent: data });
/* A problem the assistant can fix by asking differently. */
export const asProblem = (text) => ({ content: [{ type: "text", text }], isError: true });

/* A problem with the message itself. `status` is the HTTP status. */
class RpcError extends Error {
  constructor(code, message, { data, status = 200 } = {}) {
    super(message);
    this.code = code;
    this.data = data;
    this.status = status;
  }
}

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const hasMethod = (m) => isObject(m) && typeof m.method === "string";
const isRequest = (m) => hasMethod(m) && m.id !== undefined && m.id !== null;

function reply(body, status, extra = {}) {
  const headers = {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...LOCKED_DOWN,
    ...CORS,
    ...extra,
  };
  return new Response(body === null ? null : JSON.stringify(body), { status, headers });
}

const failure = (id, code, message, data) => ({
  jsonrpc: "2.0",
  id,
  error: { code, message, ...(data ? { data } : {}) },
});

/* A header can only hold plain ASCII, so other names arrive as =?base64?...?= */
function decodeHeader(value) {
  const found = /^=\?base64\?(.*)\?=$/.exec(value || "");
  if (!found) return value;
  try {
    return new TextDecoder().decode(Uint8Array.from(atob(found[1]), (c) => c.charCodeAt(0)));
  } catch {
    return value;
  }
}

/* The body, counted while it arrives. A client that doesn't say how long its
   message is gets stopped at the limit. null means too large. */
async function readBody(request, max) {
  if (Number(request.headers.get("content-length") || 0) > max) return null;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
}

/* The arguments of a tool against its own inputSchema. The tools here only
   take text, so that is all this checks. Returns a sentence, or null. */
function wrongArguments(schema, args) {
  if (!isObject(args)) return "The arguments have to be an object.";
  const known = Object.keys(schema.properties);
  const extra = Object.keys(args).find((key) => !known.includes(key));
  if (extra !== undefined) {
    return known.length ? `Unknown argument. This tool takes: ${known.join(", ")}.` : "This tool takes no arguments.";
  }
  for (const key of known) {
    if (args[key] === undefined) {
      if ((schema.required || []).includes(key)) return `The argument "${key}" is missing.`;
    } else if (typeof args[key] !== "string") {
      return `The argument "${key}" has to be text.`;
    }
  }
  return null;
}

/* Which kind of client is this, and does the message follow its rules? */
function eraOf(request, message) {
  const params = isObject(message.params) ? message.params : {};
  const meta = isObject(params._meta) ? params._meta : {};
  const inBody = meta[META + "protocolVersion"];
  const inHeader = request.headers.get("mcp-protocol-version");
  const mustRepeat = (header, value, original) => {
    if (value === original) return;
    const text = value === null ? `The ${header} header is required` : `The ${header} header does not match the body`;
    throw new RpcError(CODE.headerMismatch, text, { status: 400 });
  };

  if (typeof inBody === "string") {
    mustRepeat("MCP-Protocol-Version", inHeader, inBody);
    if (!NEW_VERSIONS.includes(inBody)) {
      throw new RpcError(CODE.unsupportedVersion, "Unsupported protocol version", {
        data: { supported: ALL_VERSIONS, requested: inBody },
        status: 400,
      });
    }
    if (isRequest(message)) {
      mustRepeat("Mcp-Method", request.headers.get("mcp-method"), message.method);
      const named = { "tools/call": params.name, "resources/read": params.uri, "prompts/get": params.name };
      if (Object.hasOwn(named, message.method)) {
        mustRepeat("Mcp-Name", decodeHeader(request.headers.get("mcp-name")), named[message.method]);
      }
      if (!isObject(meta[META + "clientCapabilities"])) {
        throw new RpcError(CODE.invalidParams, `_meta.${META}clientCapabilities is required on every request`, { status: 400 });
      }
    }
    return { isNew: true, version: inBody };
  }

  if (inHeader !== null && NEW_VERSIONS.includes(inHeader)) {
    throw new RpcError(CODE.invalidParams, `Protocol ${inHeader} needs _meta.${META}protocolVersion on every request`, { status: 400 });
  }
  if (inHeader !== null && !OLD_VERSIONS.includes(inHeader)) {
    throw new RpcError(CODE.unsupportedVersion, "Unsupported protocol version", {
      data: { supported: ALL_VERSIONS, requested: inHeader },
      status: 400,
    });
  }
  if (message.method === "initialize") {
    const asked = params.protocolVersion;
    return { isNew: false, version: OLD_VERSIONS.includes(asked) ? asked : OLD_VERSIONS[0] };
  }
  /* The header came with 2025-06-18, so a client without it is older. */
  return { isNew: false, version: inHeader || "2025-03-26" };
}

/* info          { name, title, version }
   instructions  a few sentences the assistant reads first
   tools         [{ name, title, description, inputSchema, run(args) }]
   resources     [{ uri, name, title, description, mimeType, text }]
   prompts       [{ name, title, description, arguments, render(args) }] */
export function createMcpServer({ info, instructions, tools, resources = [], prompts = [] }) {
  const without = (key, list) => list.map(({ [key]: _, ...rest }) => rest);
  const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
  const lists = {
    tools: without("run", tools).map((tool) => ({ ...tool, annotations: readOnly })),
    resources: without("text", resources),
    prompts: without("render", prompts),
  };

  async function answer(message, era) {
    const params = isObject(message.params) ? message.params : {};
    const needsText = (key) => {
      if (typeof params[key] !== "string") throw new RpcError(CODE.invalidParams, `params.${key} is required`);
    };
    const notFound = (text, data) => new RpcError(CODE.methodNotFound, text, { data, status: era.isNew ? 404 : 200 });

    switch (message.method) {
      case "initialize":
        if (era.isNew) throw notFound(`Protocol ${era.version} has no initialize`, { supported: ALL_VERSIONS });
        return { protocolVersion: era.version, capabilities: CAPABILITIES, serverInfo: info, instructions };
      case "ping":
        if (era.isNew) throw notFound(`Protocol ${era.version} has no ping`);
        return {};
      case "server/discover":
        return { supportedVersions: ALL_VERSIONS, capabilities: CAPABILITIES, instructions, ...CACHE };
      case "tools/list":
        return { tools: lists.tools, ...CACHE };
      case "tools/call": {
        needsText("name");
        const tool = tools.find((t) => t.name === params.name);
        if (!tool) throw new RpcError(CODE.invalidParams, `Unknown tool: ${params.name}`);
        const args = params.arguments ?? {};
        const problem = wrongArguments(tool.inputSchema, args);
        return problem ? asProblem(problem) : tool.run(args);
      }
      case "resources/list":
        return { resources: lists.resources, ...CACHE };
      case "resources/templates/list":
        return { resourceTemplates: [], ...CACHE };
      case "resources/read": {
        needsText("uri");
        const found = resources.find((r) => r.uri === params.uri);
        if (!found) {
          throw new RpcError(era.isNew ? CODE.invalidParams : CODE.oldResourceNotFound, `Resource not found: ${params.uri}`, {
            data: { uri: params.uri },
          });
        }
        return { contents: [{ uri: found.uri, mimeType: found.mimeType, text: found.text }], ...CACHE };
      }
      case "prompts/list":
        return { prompts: lists.prompts, ...CACHE };
      case "prompts/get": {
        needsText("name");
        const prompt = prompts.find((p) => p.name === params.name);
        if (!prompt) throw new RpcError(CODE.invalidParams, `Unknown prompt: ${params.name}`);
        const text = prompt.render(isObject(params.arguments) ? params.arguments : {});
        return { description: prompt.description, messages: [{ role: "user", content: { type: "text", text } }] };
      }
      default:
        throw notFound(`Method not found: ${message.method}`);
    }
  }

  /* One message in, one { status, body, version } out. */
  async function handle(request, message) {
    if (!isObject(message) || message.jsonrpc !== "2.0") {
      return { status: 400, body: failure(null, CODE.invalidRequest, "Not a JSON-RPC 2.0 message") };
    }
    const id = isRequest(message) ? message.id : null;
    let era = null;
    try {
      era = eraOf(request, message);
      /* Notifications and stray responses need no answer. */
      if (!isRequest(message)) return { status: 202, body: null, version: era.version };
      let result = await answer(message, era);
      if (era.isNew) result = { resultType: "complete", ...result, _meta: { [META + "serverInfo"]: info } };
      return { status: 200, body: { jsonrpc: "2.0", id, result }, version: era.version };
    } catch (error) {
      const version = era ? era.version : undefined;
      if (error instanceof RpcError) {
        return { status: error.status, body: failure(id, error.code, error.message, error.data), version };
      }
      /* What went wrong is for the log and not for the caller. */
      console.error(message.method, error);
      return { status: era?.isNew ? 500 : 200, body: failure(id, CODE.internal, "Internal error"), version };
    }
  }

  return async function fetch(request) {
    const refuse = (status, code, text, extra) => reply(failure(null, code, text), status, extra);

    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: { ...CORS, ...LOCKED_DOWN } });
    if (request.method !== "POST") {
      return refuse(405, CODE.invalidRequest, "This is an MCP address. Send JSON-RPC by POST.", { allow: "POST, OPTIONS" });
    }

    const text = await readBody(request, MAX_BODY);
    if (text === null) return refuse(413, CODE.invalidRequest, `The message is too large (${MAX_BODY} bytes at most)`);
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      return refuse(400, CODE.parse, "The body is not valid JSON");
    }

    if (!Array.isArray(body)) {
      const out = await handle(request, body);
      return reply(out.body, out.status, out.version ? { "mcp-protocol-version": out.version } : {});
    }

    /* Several messages in one POST existed in 2025-03-26 only. */
    const version = request.headers.get("mcp-protocol-version");
    if (version !== null && version !== "2025-03-26") {
      return refuse(400, CODE.invalidRequest, "This protocol version takes one message per POST");
    }
    if (!body.length) return refuse(400, CODE.invalidRequest, "Empty batch");
    if (body.length > MAX_BATCH) return refuse(400, CODE.invalidRequest, `Too many messages at once (${MAX_BATCH} at most)`);
    const outs = [];
    for (const message of body) outs.push(await handle(request, message));
    const bodies = outs.map((out) => out.body).filter((b) => b !== null);
    return reply(bodies.length ? bodies : null, bodies.length ? 200 : 202, { "mcp-protocol-version": "2025-03-26" });
  };
}
