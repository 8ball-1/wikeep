<h1><img src="src/client/static/icon.svg" width="34" alt=""> Quillhouse</h1>

**A team wiki that runs as one small program.** Write together live, search in any language, and let AI suggest edits that you approve.

```
npm install -g https://github.com/uniqueopensource/quillhouse/releases/latest/download/quillhouse.tgz
quillhouse
```

That is the whole setup. There is no database to install, no search server and no cache. Everything lives in one folder you can copy.

![A page being edited by two people](docs/editing.png)

## Why another wiki

Two things go wrong with team wikis. They are a chore to run, and their pages quietly go out of date until nobody trusts them. Quillhouse is built around fixing both.

- **Nothing to look after.** One process. Pages, search and live editing are built in.
- **Pages that stay true.** Give a page someone to look after it and how often to check it. They get a reminder, read it through, and stamp it. Everyone sees the date.
- **AI that asks first.** Any AI tool that supports MCP can search and read your wiki with exactly your access. Give it a *suggest* key and its edits wait for a person to accept.

![An edit suggested by AI, waiting for a person](docs/suggestion.png)

## What you get

- **Live editing** with everyone's cursors. Words typed while offline are kept and sent when you are back.
- **Search as you type** in any language, forgiving typing mistakes.
- **Markdown**, shown as finished text while you write. Tables, tasks, code, math, diagrams, colored notes.
- **Spaces** that are open, read-only or private. Private means private: admins cannot see inside either.
- **Full history**, with edits made using AI clearly marked. Go back to any version.
- **Comments** on selected words, replies and @mentions.
- **Public links** with an end date and a password if you want one.
- **Needs care**: one list of overdue pages, broken links and edits waiting for an answer.
- **Your pages stay yours.** Import a zip of Markdown, export everything the same way, any time.
- Templates, tags, starred pages, dark mode, phone layout.

![Home](docs/home.png)

## Running it

You need [Node.js](https://nodejs.org) 22.16 or newer.

```
quillhouse                          # http://localhost:4600, data in ~/.quillhouse
quillhouse --port 8080 --data ./wiki
quillhouse --help
```

The first start prints a link with a setup code, so only you can claim the wiki.

**With Docker**

```
docker compose up -d
docker compose logs quillhouse          # shows the setup link
```

**For your team, on a domain.** Put it behind any HTTPS proxy that passes WebSockets, and tell it its address:

```
quillhouse --url https://wiki.example.com --behind-proxy
```

With [Caddy](https://caddyserver.com) that is one line: `wiki.example.com { reverse_proxy localhost:4600 }`

**Backups.** Safe to run while people are writing:

```
quillhouse backup ./backup-monday       # a full copy, ready to start with --data
quillhouse export ./pages               # every page as a Markdown file
```

## Connecting AI

Open **Settings → AI and keys**, create a key, and copy the command it shows. For Claude Code:

```
claude mcp add --transport http wiki https://wiki.example.com/mcp --header "Authorization: Bearer qh_…"
```

| Key | What the AI can do |
| --- | --- |
| Read | Search and read pages |
| Suggest | Also propose edits and new pages. A person accepts or declines each one |
| Write | Also change pages directly. History marks each edit as made using AI |

It works with any MCP client that lets you set a header. The same keys work for the HTTP API under `/api`.

## How fast

On a 2-core cloud machine with 20,000 pages of 300 words each:

| | |
| --- | --- |
| Start | Less than 0.1 second |
| Search | About 1 ms for a rare word, about 0.1 second for words found on nearly every page |
| Memory | About 60 MB after starting, about 175 MB while busy |

## Good to know

This is version 0.1. It has a thorough test suite, but it has not had years of use or an outside security review.

- Sign-in is by email and password, with invite links. Single sign-on is not here yet.
- It does not send email. Reminders and mentions appear inside the wiki.
- It runs on one server. That suits a team, not a company of tens of thousands.
- The app is in English for now. Your pages can be in any language.

## Helping

Ideas, bug reports and changes are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md).

MIT license. Made by [uniqueoss](https://uniqueoss.com). It includes other people's open-source work, credited in [THIRD-PARTY-LICENSES.txt](THIRD-PARTY-LICENSES.txt).
