/* node tests/break_it.js
   Breaks one rule at a time in a throwaway copy and checks that the test
   meant for that rule fails. A test that passes on broken code tests nothing. */

import { execFile } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const run = promisify(execFile);
const MISTAKE = "one mistake gives one sentence, with the file and the field";

/* file, what is there, what it becomes, the test that has to notice */
const RULES = [
  ["src/mcp.js", '    mustRepeat("MCP-Protocol-Version", inHeader, inBody);\n', "", "headers have to match the body"],
  ["src/mcp.js", '      mustRepeat("Mcp-Method", request.headers.get("mcp-method"), message.method);\n', "", "headers have to match the body"],
  ["src/mcp.js", '        mustRepeat("Mcp-Name", decodeHeader(request.headers.get("mcp-name")), named[message.method]);\n', "", "headers have to match the body"],
  ["src/mcp.js", "value === null ? `The ${header} header is required`", "false ? `The ${header} header is required`", "headers have to match the body"],
  ["src/mcp.js", 'decodeHeader(request.headers.get("mcp-name"))', 'request.headers.get("mcp-name")', "a name in Base64 is read"],
  ["src/mcp.js", "if (!NEW_VERSIONS.includes(inBody)) {", "if (false) {", "a version nobody knows is refused with the ones that work"],
  ["src/mcp.js", 'if (!isObject(meta[META + "clientCapabilities"])) {', "if (false) {", "a request without its _meta is refused"],
  ["src/mcp.js", "if (inHeader !== null && NEW_VERSIONS.includes(inHeader)) {", "if (false) {", "a request without its _meta is refused"],
  ["src/mcp.js", "if (inHeader !== null && !OLD_VERSIONS.includes(inHeader)) {", "if (false) {", "an unknown version in the header is refused"],
  ["src/mcp.js", "OLD_VERSIONS.includes(asked) ? asked : OLD_VERSIONS[0]", "OLD_VERSIONS[0]", "initialize agrees on a version"],
  ["src/mcp.js", 'if (era.isNew) result = { resultType: "complete",', 'if (true) result = { resultType: "complete",', "results have no fields of the new protocol"],
  ["src/mcp.js", "if (era.isNew) throw notFound(`Protocol ${era.version} has no ping`);", "", "methods that are gone or unknown give 404"],
  ["src/mcp.js", "era.isNew ? CODE.invalidParams : CODE.oldResourceNotFound", "CODE.invalidParams", "a missing resource has the old error code"],
  ["src/mcp.js", "era.isNew ? CODE.invalidParams : CODE.oldResourceNotFound", "CODE.oldResourceNotFound", "a missing resource has the new error code"],
  ["src/mcp.js", "return { prompts: lists.prompts, ...CACHE };", "return { prompts: lists.prompts };", "every list and every resource says how long it is good for"],
  ["src/mcp.js", "if (!isRequest(message)) return { status: 202,", "if (!isRequest(message)) return { status: 200,", "ping is answered and notifications get no answer"],
  ["src/mcp.js", 'version !== null && version !== "2025-03-26"', "false", "several messages in one POST only work for the oldest protocol"],
  ["src/mcp.js", "if (body.length > MAX_BATCH)", "if (false)", "several messages in one POST only work for the oldest protocol"],
  ["src/mcp.js", "    if (size > max) {", "    if (false) {", "a body that is too large, also when its length is not given"],
  ["src/mcp.js", 'message.jsonrpc !== "2.0"', "false", "a body that is not a message"],
  ["src/mcp.js", 'if (request.method !== "POST") {', 'if (request.method === "GET") {', "everything but POST"],
  ["src/mcp.js", 'CODE.internal, "Internal error"', "CODE.internal, error.message", "an error inside never tells the caller what it was"],
  ["src/mcp.js", "      console.error(message.method, error);\n", "", "an error inside never tells the caller what it was"],
  ["src/mcp.js", "if (extra !== undefined) {", "if (false) {", "arguments of the wrong kind come back as a sentence"],
  ["src/mcp.js", '} else if (typeof args[key] !== "string") {', "} else if (false) {", "arguments of the wrong kind come back as a sentence"],
  ["src/mcp.js", "readOnlyHint: true", "readOnlyHint: false", "there are seven, and all of them say they only read"],
  ["src/mcp.js", '"access-control-allow-origin": "*"', '"access-control-allow-origin": "null"', "any web page may ask, and no answer can be framed or run"],
  ["src/mcp.js", '"x-content-type-options": "nosniff",', "", "any web page may ask, and no answer can be framed or run"],
  ["src/portfolio.js", "if (found) return asData(found);", "return asData(found || questions[0]);", "ask never passes one answer off as another"],
  ["src/portfolio.js", "            ...questions.map((q) => `- ${q.question}`),\n", "", "ask never passes one answer off as another"],
  ["src/portfolio.js", "enum: questions.map((q) => q.question), ", "", "ask gives an answer together with its own question"],
  ["src/portfolio.js", '.normalize("NFC")', "", "a question is found in any script, and however its é was typed"],
  ["src/portfolio.js", ".trim().toLowerCase();", ".trim();", "ask gives an answer together with its own question"],
  ["src/portfolio.js", 'parts.join("/") === "index" ? "" : parts.join("/")', 'parts.join("/")', "a page is found however its address is written"],
  ["src/portfolio.js", "projects.map((p) => Object.fromEntries(", "projects.map((p) => p || Object.fromEntries(", "the list of projects is short and in the order of the folder"],
  ["src/portfolio.js", "lines.filter(([tool]) => has.includes(tool))", "lines", "a tool goes away with its file, and nothing names it any more"],
  ["src/portfolio.js", '    ...(server.notes || []),\n  ].join(" ");', '  ].join(" ");', "the prompt names the role and carries the notes"],
  ["src/portfolio.js", '        ...(server.notes || []),\n      ].join("\\n"),', '      ].join("\\n"),', "the prompt names the role and carries the notes"],
  ["src/portfolio.js", "server.descriptions?.[tool.name] || ", "", "a tool can be described in your own words"],
  ["src/check.js", 'if (typeof v !== "string") return "has to be text, between quotes";', 'if (typeof v !== "string") return;', MISTAKE],
  ["src/check.js", 'if (!v.trim()) return "is empty";', "", MISTAKE],
  ["src/check.js", "pattern.test(v) ? undefined : sentence", "undefined", MISTAKE],
  ["src/check.js", 'v === "/index" ?', "false ?", MISTAKE],
  ["src/check.js", 'say("has to be a list, with [ and ]");', "0;", MISTAKE],
  ["src/check.js", 'say("has to be a group, with { and }");', "", MISTAKE],
  ["src/check.js", 'if (!Object.keys(value).length) say("is empty");', "", MISTAKE],
  ["src/check.js", 'else if (key !== field) say("is missing", [...trail, `"${key}"`]);', "", MISTAKE],
  ["src/check.js", "own.add(key);", "0;", "fields of your own are sent, and the report names them"],
  ["src/check.js", '"made!": aText', "made: aText", MISTAKE],
  ["src/check.js", '"caption!": aText', "caption: aText", MISTAKE],
  ["src/check.js", 'resume: { "*": aLink }', 'resume: { "*": aText }', MISTAKE],
  ["src/load.js", "if (!path.startsWith(root + sep)) {", "if (false) {", "a page outside the folder is refused"],
  ["src/load.js", 'error.code !== "ENOENT"', "false", MISTAKE],
  ["src/load.js", "else if (required) problems.push(`${file}: this file is missing.`);", "", MISTAKE],
  ["src/load.js", "if (!isGroup(data)) {", "if (false) {", MISTAKE],
  ["src/load.js", "if (file === MAIN) problems.push(", "if (false) problems.push(", MISTAKE],
  ["src/load.js", "if ((project.slug ?? slug) !== slug)", "if (false)", MISTAKE],
  ["src/load.js", "if (!text.trim()) problems.push(", "if (false) problems.push(", MISTAKE],
  ["src/load.js", 'const uri = page.uri || `portfolio:', 'const uri = `portfolio:', "a page can have an address of your own"],
  ["src/load.js", '  repeated("project", ', '  void ("project", ', MISTAKE],
  ["src/load.js", '  repeated("page", ', '  void ("page", ', MISTAKE],
  ["src/load.js", '  repeated("page address", ', '  void ("page address", ', MISTAKE],
  ["src/load.js", 'problems.push(`questions.json: the question "${one}" is there twice.`);', "", MISTAKE],
  ["src/load.js", "everyFile(root).filter((file) => !sent.has(file))", "[]", "a file that is not on the list is never sent, and GitHub is mentioned"],
  ["src/load.js", ' || part === "drafts"', "", "a file that is not on the list is never sent, and GitHub is mentioned"],
  ["src/load.js", 'part.startsWith(".") || ', "", "a file that is not on the list is never sent, and GitHub is mentioned"],
  ["src/load.js", "'GitHub doesn\\'t: in a public", "'In a public", "a file that is not on the list is never sent, and GitHub is mentioned"],
  ["src/load.js", "...new Set([...mails, ...phones])", "...new Set(mails)", "it finds mail addresses and phone numbers, and no dates"],
  ["src/load.js", " && !/^(19|20)\\d\\d-(0[1-9]|1[0-2])\\b/.test(t)", "", "it finds mail addresses and phone numbers, and no dates"],
  ["src/load.js", "(19|20)\\d\\d-(0[1-9]|1[0-2])\\b", "\\d{4}-\\d{2}", "it finds mail addresses and phone numbers, and no dates"],
  ["src/load.js", ".filter(([, text]) => marit.test(text))", ".filter(() => false)", "what is left of Marit in somebody else's portfolio is named"],
  ["src/load.js", "marit.test(name) ? [] : ", "", "the sample has no mistakes and leaves nothing out"],
  ["build.js", 'rmSync(here("dist/portfolio.json"), { force: true });', "", "a build with a mistake stops and leaves no old package behind"],
  ["build.js", "if (loaded.problems.length) process.exit(1);", "", "a build with a mistake stops and leaves no old package behind"],
  ["src/app.js", 'if (pathname !== "/")', "if (false)", "/mcp works with a slash too, / says how to connect, the rest is 404"],
  ["src/app.js", ' || pathname === "/mcp/"', "", "/mcp works with a slash too, / says how to connect, the rest is 404"],
  ["serve.js", "!isLocal(`http://${host}`) || ", "", "on your own computer it answers this computer only"],
  ["serve.js", " || (origin !== undefined && !isLocal(origin))", "", "on your own computer it answers this computer only"],
  ["serve.js", 'server.listen(port, "127.0.0.1",', 'server.listen(port, "0.0.0.0",', "on your own computer it answers this computer only"],
];

async function tests(change) {
  const copy = mkdtempSync(join(tmpdir(), "broken-"));
  try {
    for (const part of ["src", "tests", "portfolio", "docs", "LICENSE", "serve.js", "build.js", "package.json", "wrangler.jsonc", "README.md", ".gitignore"]) cpSync(join(ROOT, part), join(copy, part), { recursive: true });
    if (change) {
      const [file, from, to] = change;
      // Mutation patterns use LF, even on a CRLF checkout.
      const text = readFileSync(join(copy, file), "utf8").replace(/\r\n/g, "\n");
      if (text.split(from).length !== 2) return { missing: true };
      writeFileSync(join(copy, file), text.replace(from, () => to));
    }
    const { stdout } = await run(process.execPath, ["--test", "--test-reporter=tap", "tests/test.js"], { cwd: copy, timeout: 60000 }).catch((e) => e);
    return { failed: [...String(stdout).matchAll(/^\s*not ok \d+ - (.+)$/gm)].map((m) => m[1].replace(/\\(.)/g, "$1")), ran: /^# pass [1-9]/m.test(stdout) };
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}

const whole = await tests(null);
if (!whole.ran || whole.failed.length) {
  console.log("The tests have to pass before a rule can be broken.", whole.failed);
  process.exit(1);
}

let next = 0;
const unnoticed = [];
async function worker() {
  while (next < RULES.length) {
    const rule = RULES[next++];
    const { missing, failed } = await tests(rule);
    if (missing) unnoticed.push(`${rule[0]}: "${rule[1]}" is not in the file exactly once`);
    else if (!failed.includes(rule[3])) unnoticed.push(`${rule[0]}: "${rule[1]}" was broken and "${rule[3]}" still passed`);
  }
}
await Promise.all(Array.from({ length: Math.min(6, availableParallelism()) }, worker));

for (const line of unnoticed) console.log(line);
console.log(`${RULES.length - unnoticed.length} of ${RULES.length} broken rules were noticed.`);
process.exit(unnoticed.length ? 1 : 0);
