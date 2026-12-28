/* node --test tests/test.js
   Free, offline, nothing to install. */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { serve } from "../serve.js";
import { createApp } from "../src/app.js";
import { loadPortfolio, report } from "../src/load.js";
import { createMcpServer, MAX_BATCH, MAX_BODY } from "../src/mcp.js";
import { cleanPath } from "../src/portfolio.js";

const SAMPLE = fileURLToPath(new URL("../portfolio", import.meta.url));
const loaded = loadPortfolio(SAMPLE);
const app = createApp(loaded.portfolio);
const NEW = "2026-07-28";
const META = "io.modelcontextprotocol/";
const TOOLS = ["get_profile", "get_experience", "list_projects", "get_project", "ask", "get_page", "get_resume"];

const post = (body, headers = {}, to = app) =>
  to(
    new Request("https://maps.example/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );

/* An old client asks. */
async function old(method, params, headers) {
  const response = await post({ jsonrpc: "2.0", id: 7, method, params }, headers);
  return { status: response.status, headers: response.headers, ...(await response.json()) };
}

/* A new client asks. `change` can spoil the headers or the _meta. */
async function fresh(method, params = {}, change = {}) {
  const named = params.name ?? params.uri;
  const headers = { "mcp-protocol-version": NEW, "mcp-method": method, ...(named ? { "mcp-name": named } : {}), ...change.headers };
  for (const key in headers) if (headers[key] === null) delete headers[key];
  const _meta = { [META + "protocolVersion"]: NEW, [META + "clientCapabilities"]: {}, ...change.meta };
  const response = await post({ jsonrpc: "2.0", id: 7, method, params: { ...params, _meta } }, headers);
  return { status: response.status, headers: response.headers, ...(await response.json()) };
}

const call = async (name, args) => (await old("tools/call", { name, arguments: args })).result;

/* The same, asked of another portfolio. */
const askIn = async (portfolio, method, params) =>
  (await (await post({ jsonrpc: "2.0", id: 7, method, params }, {}, createApp(portfolio))).json()).result;

/* A copy of the sample folder that a test may spoil. */
const copies = [];
function spoiled(change) {
  const folder = mkdtempSync(join(tmpdir(), "portfolio-"));
  copies.push(folder);
  cpSync(SAMPLE, folder, { recursive: true });
  const write = (file, text) => {
    mkdirSync(dirname(join(folder, file)), { recursive: true });
    writeFileSync(join(folder, file), text);
  };
  const edit = (file, how) => {
    const data = JSON.parse(readFileSync(join(folder, file), "utf8"));
    how(data);
    write(file, JSON.stringify(data));
  };
  change({ edit, write, remove: (file) => rmSync(join(folder, file)) });
  return loadPortfolio(folder);
}
after(() => copies.forEach((folder) => rmSync(folder, { recursive: true, force: true })));

describe("old clients", () => {
  test("initialize agrees on a version", async () => {
    const same = await old("initialize", { protocolVersion: "2025-06-18", capabilities: {} });
    assert.equal(same.result.protocolVersion, "2025-06-18");
    assert.equal(same.result.serverInfo.name, "marit-quaile");
    assert.match(same.result.instructions, /get_profile/);
    const unknown = await old("initialize", { protocolVersion: "1999-01-01", capabilities: {} });
    assert.equal(unknown.result.protocolVersion, "2025-11-25");
  });

  test("ping is answered and notifications get no answer", async () => {
    assert.deepEqual((await old("ping")).result, {});
    const response = await post({ jsonrpc: "2.0", method: "notifications/initialized" });
    assert.equal(response.status, 202);
    assert.equal(await response.text(), "");
  });

  test("results have no fields of the new protocol", async () => {
    const { result } = await old("tools/call", { name: "get_profile" });
    assert.equal(result.resultType, undefined);
    assert.equal(result._meta, undefined);
  });

  test("a missing resource has the old error code", async () => {
    assert.equal((await old("resources/read", { uri: "portfolio://nothing" })).error.code, -32002);
  });

  test("an unknown version in the header is refused", async () => {
    const out = await old("tools/list", {}, { "mcp-protocol-version": "2024-01-01" });
    assert.equal(out.status, 400);
    assert.equal(out.error.code, -32022);
    assert.ok(out.error.data.supported.includes(NEW));
  });

  test("several messages in one POST only work for the oldest protocol", async () => {
    const two = [
      { jsonrpc: "2.0", id: 1, method: "ping" },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 2, method: "ping" },
    ];
    const answers = await (await post(two)).json();
    assert.deepEqual(answers.map((a) => a.id), [1, 2]);
    assert.equal((await post(two, { "mcp-protocol-version": "2025-11-25" })).status, 400);
    assert.equal((await post([])).status, 400);
    assert.equal((await post(Array(MAX_BATCH + 1).fill(two[0]))).status, 400);
    assert.equal((await post(Array(MAX_BATCH).fill(two[0]))).status, 200);
  });
});

describe("new clients", () => {
  test("server/discover names the versions and the server", async () => {
    const { result, headers } = await fresh("server/discover");
    assert.equal(result.resultType, "complete");
    assert.ok(result.supportedVersions.includes(NEW));
    assert.equal(result._meta[META + "serverInfo"].name, "marit-quaile");
    assert.equal(headers.get("mcp-protocol-version"), NEW);
  });

  test("every list and every resource says how long it is good for", async () => {
    const { result } = await fresh("resources/list");
    const uri = result.resources[0].uri;
    for (const [method, params] of [["server/discover"], ["tools/list"], ["prompts/list"], ["resources/list"], ["resources/templates/list"], ["resources/read", { uri }]]) {
      const out = await fresh(method, params);
      assert.equal(out.result.ttlMs, 3600000, method);
      assert.equal(out.result.cacheScope, "public", method);
    }
  });

  test("headers have to match the body", async () => {
    const params = { name: "get_profile" };
    const wrong = [
      { "mcp-protocol-version": null },
      { "mcp-protocol-version": "2025-11-25" },
      { "mcp-method": null },
      { "mcp-method": "tools/list" },
      { "mcp-name": null },
      { "mcp-name": "get_resume" },
    ];
    for (const headers of wrong) {
      const out = await fresh("tools/call", params, { headers });
      assert.equal(out.status, 400, JSON.stringify(headers));
      assert.equal(out.error.code, -32020, JSON.stringify(headers));
      assert.match(out.error.message, Object.values(headers)[0] === null ? /is required/ : /does not match/);
      assert.equal(out.id, 7);
    }
  });

  test("a name in Base64 is read", async () => {
    const encoded = `=?base64?${Buffer.from("get_profile").toString("base64")}?=`;
    assert.equal((await fresh("tools/call", { name: "get_profile" }, { headers: { "mcp-name": encoded } })).status, 200);
    const other = `=?base64?${Buffer.from("get_resume").toString("base64")}?=`;
    assert.equal((await fresh("tools/call", { name: "get_profile" }, { headers: { "mcp-name": other } })).status, 400);
  });

  test("a request without its _meta is refused", async () => {
    assert.equal((await fresh("tools/list", {}, { meta: { [META + "clientCapabilities"]: undefined } })).error.code, -32602);
    const bare = await old("tools/list", {}, { "mcp-protocol-version": NEW });
    assert.equal(bare.status, 400);
    assert.equal(bare.error.code, -32602);
  });

  test("a version nobody knows is refused with the ones that work", async () => {
    const out = await fresh("tools/list", {}, { meta: { [META + "protocolVersion"]: "2099-01-01" }, headers: { "mcp-protocol-version": "2099-01-01" } });
    assert.equal(out.status, 400);
    assert.equal(out.error.code, -32022);
    assert.equal(out.error.data.requested, "2099-01-01");
  });

  test("methods that are gone or unknown give 404", async () => {
    for (const method of ["initialize", "ping", "tools/nothing"]) {
      const out = await fresh(method);
      assert.equal(out.status, 404, method);
      assert.equal(out.error.code, -32601, method);
    }
    assert.equal((await old("tools/nothing")).status, 200);
  });

  test("a missing resource has the new error code", async () => {
    assert.equal((await fresh("resources/read", { uri: "portfolio://nothing" })).error.code, -32602);
  });
});

describe("what gets refused", () => {
  test("a body that is not a message", async () => {
    assert.equal((await (await post("{oops")).json()).error.code, -32700);
    for (const body of ['"text"', "null", "3", '{"id":1,"method":"ping"}', '{"jsonrpc":"1.0","id":1,"method":"ping"}']) {
      const response = await post(body);
      assert.equal(response.status, 400, body);
      assert.equal((await response.json()).error.code, -32600, body);
    }
  });

  test("a body that is too large, also when its length is not given", async () => {
    assert.equal((await post(" ".repeat(MAX_BODY + 1), { "content-length": String(MAX_BODY + 1) })).status, 413);
    let sent = 0;
    const endless = new ReadableStream({
      pull(controller) {
        sent += 16384;
        controller.enqueue(new Uint8Array(16384).fill(32));
      },
    });
    const response = await app(new Request("https://maps.example/mcp", { method: "POST", body: endless, duplex: "half" }));
    assert.equal(response.status, 413);
    assert.ok(sent < MAX_BODY * 3, `it read ${sent} bytes`);
  });

  test("everything but POST", async () => {
    for (const method of ["GET", "DELETE", "PUT"]) {
      const response = await app(new Request("https://maps.example/mcp", { method }));
      assert.equal(response.status, 405, method);
      assert.equal(response.headers.get("allow"), "POST, OPTIONS");
    }
  });

  test("unknown tools and prompts", async () => {
    for (const name of ["nothing", "constructor", "__proto__"]) {
      assert.equal((await old("tools/call", { name })).error.code, -32602, name);
      assert.equal((await old("prompts/get", { name })).error.code, -32602, name);
    }
    assert.equal((await old("tools/call", {})).error.code, -32602);
  });

  test("arguments of the wrong kind come back as a sentence", async () => {
    for (const [name, args, expected] of [
      ["get_project", undefined, /"slug" is missing/],
      ["get_project", { slug: 5 }, /"slug" has to be text/],
      ["get_project", { slug: "ferry-map", extra: "x" }, /This tool takes: slug/],
      ["get_profile", { x: "y" }, /takes no arguments/],
      ["ask", "text", /has to be an object|have to be an object/],
      ["ask", { question: ["a"] }, /"question" has to be text/],
    ]) {
      const result = await call(name, args);
      assert.equal(result.isError, true, name);
      assert.match(result.content[0].text, expected);
    }
  });

  test("an error inside never tells the caller what it was", async (t) => {
    const log = t.mock.method(console, "error", () => {});
    const broken = createMcpServer({
      info: { name: "x", title: "x", version: "1" },
      instructions: "x",
      tools: [{ name: "bad", inputSchema: { type: "object", properties: {} }, run: () => { throw new Error("secret path C:/x"); } }],
    });
    const text = await (await post({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "bad" } }, {}, broken)).text();
    assert.match(text, /Internal error/);
    assert.doesNotMatch(text, /secret/);
    assert.equal(log.mock.callCount(), 1);
  });
});

describe("the tools", () => {
  test("there are seven, and all of them say they only read", async () => {
    const { result } = await old("tools/list");
    assert.deepEqual(result.tools.map((t) => t.name), TOOLS);
    for (const tool of result.tools) {
      assert.deepEqual(tool.annotations, { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
      assert.equal(tool.inputSchema.additionalProperties, false);
      assert.equal(tool.run, undefined);
    }
  });

  test("each gives what the folder says", async () => {
    const file = (name) => JSON.parse(readFileSync(join(SAMPLE, name), "utf8"));
    assert.deepEqual((await call("get_profile")).structuredContent, file("about.json"));
    assert.deepEqual((await call("get_experience")).structuredContent, file("experience.json"));
    assert.deepEqual((await call("get_project", { slug: "ferry-map" })).structuredContent, { slug: "ferry-map", ...file("projects/ferry-map.json") });
    assert.equal((await call("get_page", { path: "/about" })).content[0].text, readFileSync(join(SAMPLE, "pages/about.md"), "utf8"));
    assert.deepEqual((await call("get_resume")).structuredContent, file("about.json").resume);
  });

  test("the text and the data of an answer are the same", async () => {
    const result = await call("get_experience");
    assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
  });

  test("the list of projects is short and in the order of the folder", async () => {
    const { count, projects } = (await call("list_projects")).structuredContent;
    assert.equal(count, 3);
    assert.deepEqual(projects.map((p) => p.slug), ["ferry-map", "tide-calendar", "museum-trail"]);
    assert.deepEqual(Object.keys(projects[0]), ["slug", "title", "client", "years", "summary", "url", "cover"]);
  });

  test("a wrong slug or page gets the ones that exist", async () => {
    const project = await call("get_project", { slug: "../about" });
    assert.equal(project.isError, true);
    assert.match(project.content[0].text, /ferry-map, tide-calendar, museum-trail/);
    const page = await call("get_page", { path: "/../portfolio.json" });
    assert.equal(page.isError, true);
    assert.match(page.content[0].text, /\/about/);
  });

  test("a page is found however its address is written", () => {
    for (const path of ["about", "/about", "/about/", " /about.md ", "//about", "/about.html"]) assert.equal(cleanPath(path), "/about");
    for (const path of ["", "/", "/index", "index.md"]) assert.equal(cleanPath(path), "/");
    assert.equal(cleanPath("/".repeat(60000)), "/");
  });

  test("without a path you get the first page", async () => {
    assert.match((await call("get_page")).content[0].text, /^# Marit Quaile/);
  });

  test("ask gives an answer together with its own question", async () => {
    const { questions } = JSON.parse(readFileSync(join(SAMPLE, "questions.json"), "utf8"));
    const { result } = await old("tools/list");
    assert.deepEqual(result.tools.find((t) => t.name === "ask").inputSchema.properties.question.enum, questions.map((q) => q.question));
    for (const entry of questions) {
      assert.deepEqual((await call("ask", { question: entry.question })).structuredContent, entry);
      assert.deepEqual((await call("ask", { question: ` ${entry.question.toUpperCase()}\n` })).structuredContent, entry);
    }
  });

  test("ask never passes one answer off as another", async () => {
    const asked = ["Does Marit teach English?", "Is Marit a licensed Dutch architect?", "Has Marit won any AI awards?", "What does a map cost?", "maps", "Wat kost een opdracht?", ""];
    for (const question of asked) {
      const result = await call("ask", { question });
      const [{ text }] = result.content;
      assert.equal(result.isError, true, question);
      assert.match(text, /say that it isn't on record/);
      for (const entry of loaded.portfolio.questions) {
        assert.ok(text.includes(`\n- ${entry.question}\n`), question);
        assert.ok(!text.includes(entry.answer), question);
      }
    }
  });

  test("a question is found in any script, and however its é was typed", async () => {
    const questions = [{ question: "هل ترسم ماريت خرائط؟", answer: "نعم." }, { question: "Où est le résumé ?", answer: "Ici." }];
    const ask = async (question) => (await askIn({ ...loaded.portfolio, questions }, "tools/call", { name: "ask", arguments: { question } })).structuredContent;
    assert.deepEqual(await ask(questions[0].question), questions[0]);
    assert.notEqual(questions[1].question.normalize("NFD"), questions[1].question);
    assert.deepEqual(await ask(questions[1].question.normalize("NFD")), questions[1]);
  });
});

describe("pages and the prompt", () => {
  test("a page is the same text as a resource and through get_page", async () => {
    const { result } = await old("resources/list");
    assert.deepEqual(result.resources.map((r) => r.uri), ["portfolio://marit-quaile/index.md", "portfolio://marit-quaile/about.md", "portfolio://marit-quaile/ai.md"]);
    for (const [i, resource] of result.resources.entries()) {
      assert.equal(resource.text, undefined);
      const [content] = (await old("resources/read", { uri: resource.uri })).result.contents;
      assert.equal(content.mimeType, "text/markdown");
      assert.equal(content.text, (await call("get_page", { path: loaded.portfolio.pages[i].path })).content[0].text);
    }
  });

  test("a page can have an address of your own", async () => {
    const uri = "https://maritquaile.example/about.md";
    const { portfolio, problems } = spoiled(({ edit }) => edit("portfolio.json", (d) => { d.pages[1].uri = uri; }));
    assert.deepEqual(problems, []);
    assert.match((await askIn(portfolio, "resources/read", { uri })).contents[0].text, /^# About/);
  });

  test("the prompt names the role and carries the notes", async () => {
    const text = async (args) => (await old("prompts/get", { name: "evaluate-for-role", arguments: args })).result.messages[0].content.text;
    assert.match(await text({ role: "Map designer" }), /for this role: Map designer\./);
    assert.match(await text({}), /for a role\./);
    assert.match(await text({}), /It is not current employment/);
    assert.match(await text({}), /Don't guess/);
    const { instructions } = (await old("initialize", { protocolVersion: "2025-11-25", capabilities: {} })).result;
    assert.match(instructions, /It is not current employment/);
    assert.match(instructions, /Write to hello@maritquaile\.example/);
  });

  test("a tool goes away with its file, and nothing names it any more", async () => {
    const without = {
      get_experience: ({ remove }) => remove("experience.json"),
      get_project: ({ edit }) => edit("portfolio.json", (d) => delete d.projects),
      ask: ({ remove }) => remove("questions.json"),
      get_page: ({ edit }) => edit("portfolio.json", (d) => { d.pages = []; }),
      get_resume: ({ edit }) => edit("about.json", (d) => delete d.resume),
    };
    const optional = Object.keys(without);
    for (let mix = 0; mix < 2 ** optional.length; mix++) {
      const gone = optional.filter((_, i) => mix & (2 ** i));
      const { portfolio, problems } = spoiled((folder) => gone.forEach((name) => without[name](folder)));
      assert.deepEqual(problems, []);
      const there = TOOLS.filter((name) => !gone.includes(name === "list_projects" ? "get_project" : name));
      assert.deepEqual((await askIn(portfolio, "tools/list")).tools.map((t) => t.name), there);
      assert.equal((await askIn(portfolio, "resources/list")).resources.length, gone.includes("get_page") ? 0 : 3);
      const { instructions } = await askIn(portfolio, "initialize", { protocolVersion: "2025-11-25", capabilities: {} });
      const prompt = (await askIn(portfolio, "prompts/get", { name: "evaluate-for-role" })).messages[0].content.text;
      for (const name of TOOLS) {
        const named = new RegExp(`\\b${name}\\b`);
        assert.equal(named.test(instructions), there.includes(name), `${name}, without ${gone}`);
        if (!there.includes(name)) assert.doesNotMatch(prompt, named);
      }
    }
  });

  test("a tool can be described in your own words", async () => {
    const { portfolio } = spoiled(({ edit }) => edit("portfolio.json", (d) => { d.descriptions = { ask: "Mine." }; }));
    assert.equal((await askIn(portfolio, "tools/list")).tools.find((t) => t.name === "ask").description, "Mine.");
  });
});

describe("the folder", () => {
  test("the sample has no mistakes and leaves nothing out", () => {
    const { problems, notSent, own, leftovers } = loaded;
    assert.deepEqual({ problems, notSent, own, leftovers }, { problems: [], notSent: [], own: [], leftovers: [] });
  });

  test("a file that is not on the list is never sent, and GitHub is mentioned", () => {
    const changed = spoiled(({ write, edit }) => {
      write("projects/secret-client.json", '{"title":"Secret","summary":"Not yet"}');
      write("notes.txt", "call the bank");
      write("drafts/idea.md", "an idea");
      write(".DS_Store", "x");
      edit("portfolio.json", (d) => { d.pages.pop(); });
    });
    assert.deepEqual(changed.problems, []);
    assert.deepEqual(changed.notSent, ["notes.txt", "pages/ai.md", "projects/secret-client.json"]);
    assert.doesNotMatch(JSON.stringify(changed.portfolio), /Secret|call the bank|an idea|sorting the photos/);
    assert.match(report(changed), /The server leaves these files out: notes\.txt, pages\/ai\.md, projects\/secret-client\.json\.\nGitHub doesn't: /);
    assert.match(readFileSync(new URL("../.gitignore", import.meta.url), "utf8"), /^drafts\/$/m);
  });

  test("it finds mail addresses and phone numbers, and no dates", () => {
    const { contacts } = spoiled(({ edit }) => edit("about.json", (d) => {
      d.phones = ["+31 (0)10 555 0199", "0123-456-7890"];
      d.dates = ["2023-02 2026-07", "2020-01-01 2021-12-31", "2016 to 2021"];
    }));
    assert.deepEqual(contacts, ["hello@maritquaile.example", "+31 (0)10 555 0199", "0123-456-7890"]);
  });

  test("fields of your own are sent, and the report names them", async () => {
    const changed = spoiled(({ edit }) => {
      edit("about.json", (d) => { d.linkedin = "https://example.com/marit"; });
      for (const file of ["ferry-map", "museum-trail"]) edit(`projects/${file}.json`, (d) => { d.awards = []; });
    });
    assert.deepEqual(changed.problems, []);
    assert.match(report(changed), /Fields of your own, sent as they are: "linkedin" in about\.json, "awards" in 2 files\./);
    assert.equal((await askIn(changed.portfolio, "tools/call", { name: "get_profile" })).structuredContent.linkedin, "https://example.com/marit");
  });

  test("what is left of Marit in somebody else's portfolio is named", () => {
    const changed = spoiled(({ edit, write }) => {
      edit("about.json", (d) => Object.assign(d, { name: "Somebody Else", email: "me@example.com", url: "https://example.com/", resume: { pdf: "https://example.com/cv.pdf" } }));
      write("pages/home.md", "# Somebody Else\n\nI draw maritime maps.\n");
      write("pages/about.md", "# About\n");
      write("pages/ai.md", "# AI\n");
      edit("portfolio.json", (d) => { d.projects = []; });
    });
    assert.deepEqual(changed.leftovers, ["portfolio.json", "questions.json"]);
    assert.match(report(changed), /Marit from the sample is still in: portfolio\.json, questions\.json\./);
  });

  test("one mistake gives one sentence, with the file and the field", () => {
    const main = (how) => ({ edit }) => edit("portfolio.json", how);
    const about = (how) => ({ edit }) => edit("about.json", how);
    const roles = (how) => ({ edit }) => edit("experience.json", how);
    const ferry = (how) => ({ edit }) => edit("projects/ferry-map.json", how);
    const questions = (how) => ({ edit }) => edit("questions.json", how);
    const slug = 'can only have small letters, numbers and hyphens, like "tide-calendar".';
    const link = 'has to be a link that starts with "https://".';
    const cases = [
      [({ remove }) => remove("about.json"), "about.json: this file is missing."],
      [({ write }) => write("experience.json", "[]"), "experience.json: this has to be one { ... } with names and values."],
      [main((d) => { d.name = "Marit Quaile"; }), `portfolio.json: "name" ${slug}`],
      [main((d) => delete d.title), 'portfolio.json: "title" is missing.'],
      [main((d) => { d.note = []; }), 'portfolio.json: nothing uses "note". Is it spelled right?'],
      [main((d) => { d.descriptions = { aks: "Mine." }; }), 'portfolio.json: nothing uses "aks". Is it spelled right?'],
      [main((d) => { d.notes = "Check every date."; }), 'portfolio.json: "notes" has to be a list, with [ and ].'],
      [main((d) => { d.notes[1] = 5; }), 'portfolio.json: "notes" 2 has to be text, between quotes.'],
      [main((d) => { d.projects = "ferry-map"; }), 'portfolio.json: "projects" has to be a list, with [ and ].'],
      [main((d) => d.projects.push("../about")), `portfolio.json: "projects" 4 ${slug}`],
      [main((d) => d.projects.push("lost")), "projects/lost.json: this file is missing."],
      [main((d) => d.projects.push("ferry-map")), 'portfolio.json: the project "ferry-map" is there twice.'],
      [main((d) => { d.pages[1] = null; }), 'portfolio.json: "pages" 2 has to be a group, with { and }.'],
      [main((d) => delete d.pages[1].title), 'portfolio.json: "pages" 2, "title" is missing.'],
      [main((d) => { d.pages[1].path = "about"; }), 'portfolio.json: "pages" 2, "path" has to look like "/about".'],
      [main((d) => { d.pages[1].path = "/index"; }), 'portfolio.json: "pages" 2, "path" can\'t be "/index". That is the home page, and its path is "/".'],
      [main((d) => { d.pages[1].path = "/"; }), 'portfolio.json: the page "/" is there twice.'],
      [main((d) => { d.pages[1].uri = "about"; }), 'portfolio.json: "pages" 2, "uri" has to be a full address, like "https://example.com/about.md".'],
      [main((d) => { d.pages[1].uri = "portfolio://marit-quaile/index.md"; }), 'portfolio.json: the page address "portfolio://marit-quaile/index.md" is there twice.'],
      [main((d) => { d.pages[1].file = "pages/lost.md"; }), "pages/lost.md: this file is missing."],
      [main((d) => { d.pages[1].file = "pages"; }), "pages: this file can't be read."],
      [({ write }) => write("pages/ai.md", " \n"), "pages/ai.md: this page is empty."],
      [about((d) => { d.name = " "; }), 'about.json: "name" is empty.'],
      [about((d) => { d.languages = "English"; }), 'about.json: "languages" has to be a list, with [ and ].'],
      [about((d) => { d.email = "hello"; }), 'about.json: "email" has to be a mail address, like "hello@example.com".'],
      [about((d) => { d.resume = "https://example.com/cv.pdf"; }), 'about.json: "resume" has to be a group, with { and }.'],
      [about((d) => { d.resume = {}; }), 'about.json: "resume" is empty.'],
      [about((d) => { d.resume.pdf = "cv.pdf"; }), `about.json: "resume", "pdf" ${link}`],
      [roles((d) => delete d.roles), 'experience.json: "roles" is missing.'],
      [roles((d) => delete d.roles[1].years), 'experience.json: "roles" 2, "years" is missing.'],
      [ferry((d) => { d.slug = "boat-map"; }), 'projects/ferry-map.json: "slug" has to be "ferry-map", like the file name.'],
      [ferry((d) => delete d.summary), 'projects/ferry-map.json: "summary" is missing.'],
      [ferry((d) => { d.facts.Format = 420; }), 'projects/ferry-map.json: "facts", "Format" has to be text, between quotes.'],
      [ferry((d) => delete d.images[1].made), 'projects/ferry-map.json: "images" 2, "made" is missing.'],
      [ferry((d) => delete d.images[0].caption), 'projects/ferry-map.json: "images" 1, "caption" is missing.'],
      [questions((d) => delete d.questions[0].answer), 'questions.json: "questions" 1, "answer" is missing.'],
      [questions((d) => { d.questions[1].question = "What kind of maps does marit draw? "; }), 'questions.json: the question "what kind of maps does marit draw?" is there twice.'],
      [questions((d) => { d.questions[0].sources[0].url = "ferry"; }), `questions.json: "questions" 1, "sources" 1, "url" ${link}`],
    ];
    for (const [change, sentence] of cases) assert.deepEqual(spoiled(change).problems, [sentence]);
    assert.match(spoiled(({ write }) => write("about.json", "{ oops")).problems[0], /^about\.json: this is not valid JSON\. /);
  });

  test("a build with a mistake stops and leaves no old package behind", () => {
    const copy = mkdtempSync(join(tmpdir(), "build-"));
    copies.push(copy);
    for (const part of ["src", "portfolio", "build.js", "package.json"]) cpSync(new URL(`../${part}`, import.meta.url), join(copy, part), { recursive: true });
    const build = () => spawnSync(process.execPath, ["build.js"], { cwd: copy, encoding: "utf8" });
    const packed = join(copy, "dist", "portfolio.json");
    assert.equal(build().status, 0);
    assert.deepEqual(JSON.parse(readFileSync(packed, "utf8")), loaded.portfolio);
    writeFileSync(join(copy, "portfolio", "about.json"), "{}");
    const { status, stdout } = build();
    assert.equal(status, 1);
    assert.match(stdout, /^This can't go out yet:\n {2}about\.json: "name" is missing\./);
    assert.equal(existsSync(packed), false);
  });

  test("a page outside the folder is refused", () => {
    const { problems, portfolio } = spoiled(({ edit }) => edit("portfolio.json", (d) => {
      d.pages[1].file = fileURLToPath(new URL("../package.json", import.meta.url));
      d.pages[2].file = "../../package.json";
    }));
    assert.equal(problems.filter((p) => /outside the portfolio folder/.test(p)).length, 2);
    assert.equal(portfolio.pages.length, 1);
  });
});

describe("the README", () => {
  test("its files, tools and numbers are the real ones", async () => {
    const read = (path) => readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), "utf8");
    // Git can check out Markdown with CRLF. The server always prints LF.
    const readme = read("README.md").replace(/\r\n/g, "\n");
    for (const [, link] of readme.matchAll(/\]\((?!https?:)([^)#]+)\)/g)) assert.ok(existsSync(new URL(`../${link}`, import.meta.url)), link);
    const { result } = await old("tools/list");
    assert.deepEqual([...readme.matchAll(/^\| `([a-z_]+)` \|/gm)].map((m) => m[1]), result.tools.map((t) => t.name));
    assert.ok(readme.includes(report(loaded)));
    assert.ok(readme.includes(`| ${read("tests/test.js").match(/^ {2}test\(/gm).length} pass |`));
    const rules = read("tests/break_it.js").match(/^ {2}\["/gm).length;
    assert.ok(readme.includes(`| ${rules} of ${rules} noticed |`));
  });
});

describe("the address", () => {
  test("/mcp works with a slash too, / says how to connect, the rest is 404", async () => {
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" });
    assert.equal((await app(new Request("https://maps.example/mcp/", { method: "POST", body }))).status, 200);
    const home = await app(new Request("https://maps.example/"));
    assert.match(await home.text(), /claude mcp add --transport http marit-quaile https:\/\/maps\.example\/mcp/);
    for (const path of ["/portfolio.json", "/dist/portfolio.json", "/mcp/x", "/pages/about.md"]) {
      assert.equal((await app(new Request(`https://maps.example${path}`))).status, 404, path);
    }
  });

  test("any web page may ask, and no answer can be framed or run", async () => {
    const answers = [
      await post({ jsonrpc: "2.0", id: 1, method: "ping" }, { origin: "https://chat.example" }),
      await app(new Request("https://maps.example/mcp", { method: "OPTIONS" })),
    ];
    for (const { headers } of answers) {
      assert.equal(headers.get("access-control-allow-origin"), "*");
      assert.match(headers.get("access-control-allow-headers"), /Mcp-Name/);
      assert.match(headers.get("content-security-policy"), /default-src 'none'/);
    }
    assert.equal(answers[0].headers.get("x-content-type-options"), "nosniff");
    assert.equal(answers[0].headers.get("cache-control"), "no-store");
    assert.equal(answers[0].headers.get("set-cookie"), null);
  });

  test("on your own computer it answers this computer only", async () => {
    const server = await serve(app, 0);
    const { port, address } = server.address();
    const ask = (headers) =>
      new Promise((done, failed) => {
        const req = httpRequest({ port, host: "127.0.0.1", path: "/mcp", method: "POST", headers }, (res) => {
          let text = "";
          res.on("data", (part) => (text += part)).on("end", () => done({ status: res.statusCode, text }));
        });
        req.on("error", failed).end(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }));
      });
    try {
      assert.equal(address, "127.0.0.1");
      const good = await ask({});
      assert.equal(good.status, 200);
      assert.equal(JSON.parse(good.text).result.tools.length, 7);
      assert.equal((await ask({ origin: "http://localhost:6274" })).status, 200);
      assert.equal((await ask({ host: "evil.example" })).status, 403);
      assert.equal((await ask({ host: "localhost.evil.example" })).status, 403);
      assert.equal((await ask({ origin: "https://evil.example" })).status, 403);
      assert.equal((await ask({ origin: "null" })).status, 403);
    } finally {
      server.close();
    }
  });
});
