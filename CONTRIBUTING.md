# Helping with Quillhouse

```
npm install
npm run dev        # rebuilds as you type; data goes in ./.data
npm run check      # types
npm test           # server, access rules, live editing, AI connection
npm run test:browser   # the whole app in Chrome, as two people
```

## Where things are

| Folder | What is in it |
| --- | --- |
| `src/server/core.ts` | People, sign-in, and `Access`: the only place that decides who may see or change something |
| `src/server/pages.ts` | Pages, search, history, suggestions, comments, checks |
| `src/server/live.ts` | Live editing |
| `src/server/mcp.ts` | The AI connection |
| `src/server/files.ts` | Uploads, import, export, backup |
| `src/client/` | The app people see |

## Three rules

1. **Every read goes through `Access`.** Do not keep a second copy of who can see what, anywhere.
2. **One process, no services to install.** If a feature needs another server, it does not belong in the core.
3. **Plain words.** Say what a button does. Errors say what went wrong and what to do next.

For a big change, please open an issue first so we can agree on the shape of it.
