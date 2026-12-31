# A portfolio that AI assistants can read

An illustrator drew a museum trail in Dutch and English. Does that mean she teaches English? The first version of my portfolio assistant said yes.

![Fictional illustrator Marit Quaile. The portfolio records work in Dutch and English. A keyword match suggested she teaches English. The revised answer says her portfolio does not mention teaching.](docs/museum-trail.png)

I built this [MCP](https://modelcontextprotocol.io) server so someone hiring a designer can ask an assistant about projects, experience and skills. The server reads the material the designer chooses to share.

**[Read the museum project](portfolio/projects/museum-trail.json)** · [See the five answers on file](portfolio/questions.json) · [Try the sample locally](#try-it-on-your-computer)

## What a hiring manager can ask

Marit Quaile is a fictional illustrator and map maker in Rotterdam. Her clients are fictional too. I connected Claude Haiku 4.5 to the sample portfolio and asked four questions.

| I asked | What Claude found |
|---|---|
| Would Marit suit a museum that wants a trail for children in Dutch and English? | Yes. There is one from 2022, drawn and written in both |
| Does Marit still work at Pennyfeather? | No, that job ended in 2021 |
| Does Marit teach English? | The portfolio doesn't mention it |
| What would it cost? | Prices aren't published, and here is where to write |

## Why the third answer changed

The first version compared the words of a question with keywords. "Does Marit teach English?" contains the word English, so it got the answer about languages, marked as verified, and Claude told me that Marit teaches. I had asked Codex, another AI, to review the project, and it found this.

Now the assistant sees the questions Marit has answered. It can ask for one of those answers verbatim. If it requests a question that isn't on the list, the server returns the available questions without an answer. The assistant still has to decide which question fits.

I put the same 24 questions to both versions, in one chat each. The first version got 3 right and the new one all 24. Most of the 24 were chosen because the first version failed on them, so this shows the fix and says nothing about other questions.

## My own portfolio

My [design portfolio](https://elmahdy.art) has a separate live server. For example, ask which World Bank publications I worked on and compare the answer with the [GPSA publication series](https://elmahdy.art/projects/gpsa-reports). In Claude Code, connect with this command.

```
claude mcp add --transport http elmahdy https://elmahdy.art/mcp
```

There is no login. The live site uses its own code and data. The teaching example above uses the sample in this repository.

## Try it on your computer

You need [Node](https://nodejs.org) 22 or newer. The sample server needs no packages, account or API key. Any AI assistant you connect uses its own plan or billing.

```
git clone https://github.com/elmahdy-art/portfolio-mcp
cd portfolio-mcp
node serve.js
```

The server starts with Marit’s fictional portfolio and prints the connection command. To check the sample without an assistant, run `node --test tests/test.js` from the project folder.

## What an assistant can ask for

| Tool | What it gives |
|---|---|
| `get_profile` | who you are, where you are and how to reach you |
| `get_experience` | your roles, dates and education |
| `list_projects` | every project in one line |
| `get_project` | one project in full, with a label on every image that says how it was made |
| `ask` | your answer to one of the questions on your list |
| `get_page` | a page of your site as text |
| `get_resume` | where to download your résumé |

The pages can also be attached to a chat as files. There is one ready prompt, `evaluate-for-role`, for someone who is hiring.

## Put your own work in

Everything you edit is in [`portfolio`](portfolio).

| File | What goes in it |
|---|---|
| [`portfolio.json`](portfolio/portfolio.json) | the name of the server, and the list of projects and pages that go out |
| [`about.json`](portfolio/about.json) | you |
| [`experience.json`](portfolio/experience.json) | your roles |
| [`questions.json`](portfolio/questions.json) | questions people ask, with your answers |
| `projects/` | one file for each project |
| `pages/` | your pages, as markdown |

You can leave out `experience.json`, `questions.json`, the projects, the pages or the résumé. The tool that needs them goes away, and so does every sentence that mentions it.

Two lists are worth some time. An assistant reads the `notes` in `portfolio.json` first, so put there what it gets wrong when nobody tells it, such as a job that has ended. In `questions.json`, write each question the way people ask it. One language is enough.

Then check it:

```
node build.js
```

It checks every field of the template. When something is wrong it names the file and the field, and it stops:

```
projects/ferry-map.json: "images" 2, "made" is missing.
```

When nothing is wrong it says what strangers will be able to read:

```
Marit Quaile: 3 projects, 3 pages, 5 answers.
Anybody can read all of it once it is online. Mail addresses and phone numbers in it: hello@maritquaile.example.
```

It also tells you when Marit is still somewhere in your files. It only knows the usual kinds of phone number, so read your files yourself too. Fields you add are sent along with the others, and it names them.

What each field has to be is in [`src/check.js`](src/check.js). After a change, stop `serve.js` and start it again.

## Put it online

**Review the files first.** Anyone can read the published portfolio. Use `node build.js` to check the contents and review any extra fields. A public GitHub repository also exposes tracked files outside the server’s list. Keep unpublished drafts out of Git.

It is ready for [Cloudflare Workers](https://developers.cloudflare.com/workers/), where my own site runs. Choose a name in [`wrangler.jsonc`](wrangler.jsonc), then:

```
npx wrangler deploy
```

Cloudflare asks you to sign in the first time. At the end it prints your address. Assistants connect to that address with `/mcp` at the end. In a browser, the address with `/mcp` shows an error, which is normal, and the one without it says how to connect.

## What it does and doesn't do

- **Every answer is your own text.** There is no AI on the server, and an answer always comes with the question it belongs to. What an assistant makes of it is still up to the assistant.
- **Everything on your list is public.** There is no login. A file that isn't on the list never goes to the server, but in a public GitHub repository anybody can still read it. Keep drafts in a folder called `drafts`, because Git skips that one. If you upload your files to GitHub by hand, leave it out yourself.
- **It only reads.** No tool can change anything, and the server keeps nothing between two questions.
- **It keeps no log of the questions.** It only logs its own errors. Cloudflare still sees the traffic, as any host does.
- **It has no limit on how often someone asks.** One message can hold 64 KB at most.
- **Don't use it for private data.** Any web page may call it, which is fine for a portfolio and wrong for anything else.

## How it was tested

The local checks cover this portfolio and the behavior of its seven tools. The official suites also test features this server does not implement. The table reports both sets of results separately.

```
node --test tests/test.js
node tests/break_it.js
```

| Check | Result |
|---|---|
| The tests, free and offline | 47 pass |
| Rules broken on purpose, to see if a test notices | 79 of 79 noticed |
| My real portfolio in this server, compared with the server on my site | 136 of 136 answers the same, without `ask`, which works in another way here, and without two fields that only my site has |
| [Official MCP tests](https://github.com/modelcontextprotocol/conformance), protocol 2025-11-25 | 36 pass, 23 fail |
| The same, protocol 2026-07-28 | 76 pass, 29 fail |
| Official MCP client libraries, 1.32.3 and 2.6.0 | both work, with Node and in Cloudflare's local runtime |

The official tests that fail look for test tools with fixed names, or for things this server doesn't do, such as logging. For text, errors, pages and prompts I gave the same [`src/mcp.js`](src/mcp.js) the names they look for, and those pass.

I tested it on Windows, with Claude Code as the only assistant. I haven't tried a Mac, Linux or other assistants, and I haven't uploaded the sample to Cloudflare.

## How it is built

| File | What it does |
|---|---|
| [`src/mcp.js`](src/mcp.js) | the MCP protocol, old and new. It knows nothing about portfolios, so you can use it for something else |
| [`src/portfolio.js`](src/portfolio.js) | the seven tools, the prompt and what an assistant reads first |
| [`src/check.js`](src/check.js) | what each field has to be |
| [`src/load.js`](src/load.js) | reads the folder, names the mistakes and says what goes out |
| [`src/app.js`](src/app.js) | puts them together |
| [`src/worker.js`](src/worker.js), [`serve.js`](serve.js) | start it on Cloudflare, or on your computer |

The protocol changed in July 2026. Older assistants say hello first and newer ones don't, so the server answers both at the same address.

## My role

I'm [Mohamed Elmahdy](https://elmahdy.art), a graphic designer in Washington, DC. I wanted a hiring manager to be able to check an answer against the work. I reviewed what the assistant said about Marit and compared the two versions on the same questions. Claude Code wrote most of the code. Codex reviewed the sample and helped with the Windows test and this presentation.

## License

The [MIT License](LICENSE) covers the code in this repository. It excludes fonts and artwork, including illustrations, screenshots and graphics. Third party materials retain their own licenses.
