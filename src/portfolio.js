/* The portfolio side: seven tools, the pages as resources, and one prompt.
   Every answer is text or data from the portfolio folder. Nothing is
   generated here and no model is called. */

import { asData, asProblem, asText } from "./mcp.js";

const NO_ARGUMENTS = { type: "object", properties: {}, additionalProperties: false };

const oneText = (key, about, required) => ({
  type: "object",
  properties: { [key]: { type: "string", ...about } },
  ...(required ? { required: [key] } : {}),
  additionalProperties: false,
});

/* A question is the same question in capitals, or with é typed as two letters. */
export const plain = (text) => text.normalize("NFC").trim().toLowerCase();

/* "about", "/about/" and "/about.md" all mean "/about", and "/index" is "/". */
export function cleanPath(path) {
  const parts = path.trim().replace(/\.(md|html)$/, "").split("/").filter(Boolean);
  return "/" + (parts.join("/") === "index" ? "" : parts.join("/"));
}

const IN_LIST = ["slug", "title", "client", "years", "summary", "url", "markdown", "cover"];

export function createPortfolio(portfolio) {
  const { person, server, projects, pages, questions, experience } = portfolio;
  const slugs = projects.map((p) => p.slug).join(", ");
  const paths = pages.map((p) => p.path).join(", ");

  const tools = [
    {
      name: "get_profile",
      title: "Profile",
      description: `Who ${person.name} is: role, location, languages, contact and links. Start here.`,
      inputSchema: NO_ARGUMENTS,
      run: () => asData(person),
    },
    experience && {
      name: "get_experience",
      title: "Experience",
      description: `The résumé of ${person.name} as data: every role with dates, employer and highlights, and the education.`,
      inputSchema: NO_ARGUMENTS,
      run: () => asData(experience),
    },
    projects.length && {
      name: "list_projects",
      title: "Projects",
      description: "Every project with its title, client, years and one line about it.",
      inputSchema: NO_ARGUMENTS,
      run: () =>
        asData({
          count: projects.length,
          projects: projects.map((p) => Object.fromEntries(IN_LIST.filter((key) => key in p).map((key) => [key, p[key]]))),
        }),
    },
    projects.length && {
      name: "get_project",
      title: "One project",
      description: "One project in full: the story, the facts, and every image with a label that says how it was made. Use list_projects for the slugs.",
      inputSchema: oneText("slug", { description: `Project slug from list_projects, for example ${projects[0].slug}` }, true),
      run: ({ slug }) => {
        const project = projects.find((p) => p.slug === slug.trim().toLowerCase());
        return project ? asData(project) : asProblem(`There is no project with that slug. The slugs are: ${slugs}`);
      },
    },
    /* The assistant picks the question, because it understands what people mean
       and in which language. Matching words here gave wrong answers. */
    questions.length && {
      name: "ask",
      title: "Ask the portfolio",
      description:
        `Questions that ${person.name} has answered. Pick the one that means the same as yours, whatever language you were asked in, and send it word for word. ` +
        "If none means the same, there is no answer on record: say so, and don't stretch another answer to fit.",
      inputSchema: oneText("question", { enum: questions.map((q) => q.question), description: "One of these questions, word for word" }, true),
      run: ({ question }) => {
        const found = questions.find((q) => plain(q.question) === plain(question));
        if (found) return asData(found);
        return asProblem(
          [
            "There is no answer to that on record. These questions have one:",
            ...questions.map((q) => `- ${q.question}`),
            "If one of them means the same, ask it word for word. If none does, say that it isn't on record.",
          ].join("\n"),
        );
      },
    },
    pages.length && {
      name: "get_page",
      title: "Page as markdown",
      description: `One page as markdown. The pages are: ${paths}`,
      inputSchema: oneText("path", { description: `The page, for example ${pages.at(-1).path}. Without it you get ${pages[0].path}` }, false),
      run: ({ path = pages[0].path }) => {
        const page = pages.find((p) => p.path === cleanPath(path));
        return page ? asText(page.text) : asProblem(`There is no such page. The pages are: ${paths}`);
      },
    },
    person.resume && {
      name: "get_resume",
      title: "Résumé",
      description: "Where to download the résumé.",
      inputSchema: NO_ARGUMENTS,
      run: () => asData(person.resume),
    },
  ].filter(Boolean);

  for (const tool of tools) tool.description = server.descriptions?.[tool.name] || tool.description;
  const has = tools.map((tool) => tool.name);

  return {
    info: { name: server.name, title: server.title, version: server.version },
    instructions: introduction(portfolio, has),
    tools,
    resources: pages.map((page) => ({
      uri: page.uri,
      name: `${page.path === "/" ? "index" : page.path.slice(1)}.md`,
      title: page.title,
      description: page.description,
      mimeType: "text/markdown",
      text: page.text,
    })),
    prompts: [evaluatePrompt(portfolio, has)],
  };
}

/* Keeps the lines of tools that are there. A portfolio without a résumé must
   not send anybody to get_resume. */
const linesFor = (has, lines) => lines.filter(([tool]) => has.includes(tool)).map(([, text]) => text);

/* What an assistant reads before it does anything. The notes come from
   portfolio.json: they are what an assistant gets wrong when nobody tells it. */
function introduction({ person, server }, has) {
  return [
    server.description,
    "Every answer is the portfolio's own text, and nothing is generated.",
    ...linesFor(has, [
      ["get_profile", "Start with get_profile."],
      ["get_experience", "Use get_experience for roles and dates."],
      ["get_project", "Use list_projects and get_project for the work."],
      ["ask", "Use ask for questions that are already answered."],
      ["get_page", "Use get_page for the text of a page."],
      ["get_resume", "Use get_resume for the résumé."],
    ]),
    ...(person.email ? [`Write to ${person.email} for anything that isn't here.`] : []),
    ...(server.notes || []),
  ].join(" ");
}

/* A ready question for whoever is hiring. */
function evaluatePrompt({ person, server }, has) {
  const steps = linesFor(has, [
    ["get_profile", `get_profile for who ${person.name} is and how to get in touch.`],
    ["get_experience", "get_experience for roles and dates."],
    ["get_project", "list_projects, then get_project for the projects closest to the role, three at most."],
    ["get_resume", "get_resume for the document to attach."],
  ]);

  return {
    name: "evaluate-for-role",
    title: `Evaluate ${person.name} for a role`,
    description: `Compare ${person.name} with a role, using only what this server has on record.`,
    arguments: [{ name: "role", description: "The role or the brief", required: false }],
    render: ({ role }) =>
      [
        `Evaluate ${person.name} for ${typeof role === "string" && role.trim() ? `this role: ${role.trim()}` : "a role"}.`,
        "Use only this server's tools, and say which fact came from which tool:",
        ...steps.map((text, i) => `${i + 1}. ${text}`),
        "Say plainly what is on record and what is not. Don't guess what is missing.",
        ...(server.notes || []),
      ].join("\n"),
  };
}
