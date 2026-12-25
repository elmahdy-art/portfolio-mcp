/* What each field of the portfolio folder has to be, and a check that names
   what is wrong by its place in the file. */

export const isGroup = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/* The kinds of value. Each one gives a sentence when the value is wrong, and
   nothing when it is right. */
export function aText(v) {
  if (typeof v !== "string") return "has to be text, between quotes";
  if (!v.trim()) return "is empty";
}
const textLike = (pattern, sentence) => (v) => aText(v) || (pattern.test(v) ? undefined : sentence);

export const aSlug = textLike(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'can only have small letters, numbers and hyphens, like "tide-calendar"');
const aMail = textLike(/^\S+@\S+\.\S+$/, 'has to be a mail address, like "hello@example.com"');
const aLink = textLike(/^https?:\/\/[^\s/]+\S*$/, 'has to be a link that starts with "https://"');
const anAddress = textLike(/^[a-z][a-z0-9+.-]*:\S+$/i, 'has to be a full address, like "https://example.com/about.md"');
const likeAPath = textLike(/^\/([a-z0-9-]+(\/[a-z0-9-]+)*)?$/, 'has to look like "/about"');
export const aPath = (v) => (v === "/index" ? 'can\'t be "/index". That is the home page, and its path is "/"' : likeAPath(v));

/* A name with "!" has to be there. [x] is a list of x, and { "*": x } is a
   group whose names you choose yourself. */
export const SHAPES = {
  portfolio: {
    "name!": aSlug,
    "title!": aText,
    "version!": aText,
    "description!": aText,
    notes: [aText],
    descriptions: {
      get_profile: aText,
      get_experience: aText,
      list_projects: aText,
      get_project: aText,
      ask: aText,
      get_page: aText,
      get_resume: aText,
    },
    projects: [aSlug],
    pages: [{ "path!": aPath, "file!": aText, "title!": aText, description: aText, uri: anAddress }],
  },
  about: {
    "name!": aText,
    role: aText,
    location: aText,
    languages: [aText],
    intro: aText,
    email: aMail,
    url: aLink,
    resume: { "*": aLink },
  },
  experience: {
    "roles!": [{ "years!": aText, "role!": aText, employer: aText, highlights: [aText] }],
    education: [aText],
  },
  questions: {
    "questions!": [{ "question!": aText, "answer!": aText, sources: [{ "label!": aText, "url!": aLink }] }],
  },
  project: {
    slug: aSlug,
    "title!": aText,
    "summary!": aText,
    client: aText,
    years: aText,
    url: aLink,
    markdown: aLink,
    cover: aLink,
    opening: aText,
    facts: { "*": aText },
    images: [{ "url!": aLink, "caption!": aText, "made!": aText }],
  },
};

/* wrong  sentences like: "images" 2, "made" is missing
   own    names of fields that are not in the shape */
export function check(value, shape) {
  const wrong = [];
  const own = new Set();

  function look(value, shape, trail) {
    const say = (sentence, at = trail) => wrong.push(`${at.join(", ")} ${sentence}`);
    if (typeof shape === "function") {
      const sentence = shape(value);
      if (sentence) say(sentence);
    } else if (Array.isArray(shape)) {
      if (!Array.isArray(value)) say("has to be a list, with [ and ]");
      else value.forEach((one, i) => look(one, shape[0], [...trail.slice(0, -1), `${trail.at(-1)} ${i + 1}`]));
    } else if (!isGroup(value)) {
      say("has to be a group, with { and }");
    } else if (shape["*"]) {
      if (!Object.keys(value).length) say("is empty");
      for (const key of Object.keys(value)) look(value[key], shape["*"], [...trail, `"${key}"`]);
    } else {
      for (const field of Object.keys(shape)) {
        const key = field.replace("!", "");
        if (Object.hasOwn(value, key)) look(value[key], shape[field], [...trail, `"${key}"`]);
        else if (key !== field) say("is missing", [...trail, `"${key}"`]);
      }
      for (const key of Object.keys(value)) {
        if (!Object.hasOwn(shape, key) && !Object.hasOwn(shape, `${key}!`)) own.add(key);
      }
    }
  }

  look(value, shape, []);
  return { wrong, own };
}
