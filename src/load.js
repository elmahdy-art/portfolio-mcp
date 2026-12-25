/* Reads the portfolio folder, checks it and packs it into one object. What is
   wrong is named with its file and field, and the report says what strangers
   will be able to read, so nobody is surprised after publishing. */

import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { aPath, aSlug, aText, check, isGroup, SHAPES } from "./check.js";
import { plain } from "./portfolio.js";

const MAIN = "portfolio.json";
const list = (v) => (Array.isArray(v) ? v : []);
const twice = (values) => [...new Set(values.filter((v, i) => values.indexOf(v) !== i))];

export function loadPortfolio(folder) {
  const root = resolve(folder);
  const problems = [];
  const sent = new Map();
  const own = new Map();

  function read(file, required) {
    const path = resolve(root, file);
    if (!path.startsWith(root + sep)) {
      problems.push(`${file}: this file is outside the portfolio folder.`);
      return null;
    }
    try {
      const text = readFileSync(path, "utf8").replace(/^\uFEFF/, "");
      sent.set(relative(root, path).split(sep).join("/"), text);
      return text;
    } catch (error) {
      if (error.code !== "ENOENT") problems.push(`${file}: this file can't be read.`);
      else if (required) problems.push(`${file}: this file is missing.`);
      return null;
    }
  }

  function readJson(file, shape, required) {
    const text = read(file, required);
    if (text === null) return null;
    let data;
    try {
      data = JSON.parse(text);
    } catch (error) {
      problems.push(`${file}: this is not valid JSON. ${error.message}`);
      return null;
    }
    if (!isGroup(data)) {
      problems.push(`${file}: this has to be one { ... } with names and values.`);
      return null;
    }
    const found = check(data, shape);
    for (const sentence of found.wrong) problems.push(`${file}: ${sentence}.`);
    for (const key of found.own) {
      if (file === MAIN) problems.push(`${file}: nothing uses "${key}". Is it spelled right?`);
      else own.set(key, [...(own.get(key) || []), file]);
    }
    return data;
  }

  const server = readJson(MAIN, SHAPES.portfolio, true) || {};
  const person = readJson("about.json", SHAPES.about, true) || {};
  const experience = readJson("experience.json", SHAPES.experience, false);
  const questions = list(readJson("questions.json", SHAPES.questions, false)?.questions);

  const projects = [];
  for (const slug of list(server.projects)) {
    if (aSlug(slug)) continue;
    const file = `projects/${slug}.json`;
    const project = readJson(file, SHAPES.project, true);
    if (!project) continue;
    if ((project.slug ?? slug) !== slug) problems.push(`${file}: "slug" has to be "${slug}", like the file name.`);
    projects.push({ slug, ...project });
  }

  const pages = [];
  for (const page of list(server.pages)) {
    if (!isGroup(page) || aPath(page.path) || aText(page.file)) continue;
    const { path, file, title, description = title } = page;
    const text = read(file, true);
    if (text === null) continue;
    if (!text.trim()) problems.push(`${file}: this page is empty.`);
    /* The address an assistant opens the page by. Without one of your own it is made from the path. */
    const uri = page.uri || `portfolio://${server.name}${path === "/" ? "/index" : path}.md`;
    pages.push({ path, title, description, uri, text });
  }

  const repeated = (what, values) => twice(values).forEach((one) => problems.push(`${MAIN}: the ${what} "${one}" is there twice.`));
  repeated("project", list(server.projects));
  repeated("page", pages.map((page) => page.path));
  repeated("page address", [...new Map(pages.map((page) => [page.path, page.uri])).values()]);
  for (const one of twice(questions.map((q) => (aText(q?.question) ? null : plain(q.question))).filter(Boolean))) {
    problems.push(`questions.json: the question "${one}" is there twice.`);
  }

  const { projects: _projects, pages: _pages, ...rest } = server;
  const portfolio = { server: rest, person, experience, projects, pages, questions };
  return {
    portfolio,
    problems,
    notSent: everyFile(root).filter((file) => !sent.has(file)),
    contacts: contactsIn(portfolio),
    own: [...own].map(([key, files]) => `"${key}" in ${files.length === 1 ? files[0] : `${files.length} files`}`),
    leftovers: fromTheSample(person.name, sent),
  };
}

/* Git skips a folder called "drafts" too, and hidden files are the computer's own. */
function everyFile(root) {
  try {
    return readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => relative(root, join(entry.parentPath, entry.name)).split(sep).join("/"))
      .filter((file) => !file.split("/").some((part) => part.startsWith(".") || part === "drafts"))
      .sort();
  } catch {
    return [];
  }
}

/* Mail addresses and what looks like a phone number, anywhere in what is sent. */
function contactsIn(portfolio) {
  const text = JSON.stringify(portfolio);
  const mails = text.match(/[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(\.[\p{L}\p{N}-]+)+/gu) || [];
  const phones = (text.match(/\+?\(?\d[\d\s().-]{7,}\d/g) || []).filter((t) => {
    const digits = t.replace(/\D/g, "").length;
    return digits >= 9 && digits <= 15 && !/^(19|20)\d\d-(0[1-9]|1[0-2])\b/.test(t);
  });
  return [...new Set([...mails, ...phones])];
}

/* Files that still speak of Marit, in a portfolio of somebody else. */
function fromTheSample(name, sent) {
  const marit = /\bmarit\b|maritquaile/i;
  return marit.test(name) ? [] : [...sent].filter(([, text]) => marit.test(text)).map(([file]) => file);
}

/* The same few lines for build.js and serve.js. */
export function report({ portfolio, problems, notSent, contacts, own, leftovers }) {
  if (problems.length) return ["This can't go out yet:", ...problems.map((p) => `  ${p}`)].join("\n");
  const count = (all, one) => `${all.length} ${one}${all.length === 1 ? "" : "s"}`;
  return [
    `${portfolio.person.name}: ${count(portfolio.projects, "project")}, ${count(portfolio.pages, "page")}, ${count(portfolio.questions, "answer")}.`,
    `Anybody can read all of it once it is online. Mail addresses and phone numbers in it: ${contacts.join(", ") || "none"}.`,
    own.length && `Fields of your own, sent as they are: ${own.join(", ")}.`,
    leftovers.length && `Marit from the sample is still in: ${leftovers.join(", ")}.`,
    notSent.length &&
      `The server leaves these files out: ${notSent.join(", ")}.\n` +
        'GitHub doesn\'t: in a public repository anybody can read them. Git skips a folder called "drafts", so keep them in one.',
  ]
    .filter(Boolean)
    .join("\n");
}
