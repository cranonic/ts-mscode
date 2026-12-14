# TypeScript and JavaScript for Mono Studio

Full **TypeScript** & **JavaScript** language support via built-in **Web Worker LSP** (default) or external [`typescript-language-server`](https://github.com/typescript-language-server/typescript-language-server) in Alpine proot / native Termux.

---

## Features

| Feature | Status |
|--------|--------|
| Completions / auto-import | ✅ |
| Hover & signature help | ✅ |
| Go to definition / references | ✅ |
| Rename & code actions | ✅ |
| Diagnostics (validate) | ✅ |
| **Inlay hints** (types, params, enums) | ✅ |
| Status bar LSP controls (`{TS}` / `{JS}`) | ✅ |
| Format document | ✅ |
| JS / JSX / TS / TSX | ✅ |
| Project `tsconfig.json` / `jsconfig.json` | ✅ |

Inlay hints require:
1. Extension settings (`Settings → Extensions → TS/JS → Inlay Hints`) enabled
2. Editor (`Settings → Editor → Inlay Hints`) enabled

---

## Commands

- **TypeScript: Language Server Controls** — `typescript.lspActions` (also clickable from status bar `{TS}` / `{JS}`)
- **TypeScript: Start TS Server** — `typescript.startTsServer`
- **TypeScript: Stop TS Server** — `typescript.stopTsServer`
- **TypeScript: Restart TS Server** — `typescript.restartTsServer`
- **TypeScript: Toggle Language Server Mode** — `typescript.selectServerMode`
- **TypeScript: Select TypeScript Version** — `typescript.selectTypeScriptVersion`
- **TypeScript: Go to Project Configuration** — `typescript.goToProjectConfig`
- **TypeScript: Open TS Server Log** — `typescript.openTsServerLog`
- **JavaScript: Reload Projects** — `javascript.reloadProjects`

---

## Settings

All extension settings live under **Settings → Extensions → TS/JS** (`Validation`, `TS Server`, `Status Bar`, `Suggest`, `Preferences`, `Hover`, `Inlay Hints`, `Format`, `Refactor`, `Diagnostics`).

## Support

*   **GitHub Profile:** [Sou6900](https://github.com/Sou6900)
*   **YouTube:** [@devsou](https://www.youtube.com/@devsou)
*   **Telegram (Mono Studio):** [monostudio](https://t.me/monostudio_in)
*   **Telegram (Dev):** [sourav0chand](https://t.me/sourav0chand)
