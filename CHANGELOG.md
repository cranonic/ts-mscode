# Changelog

## 1.2.0
- Added status bar LSP indicator (`{TS}`, `{JS}`, `{JSX}`, `{TSX}`) with live state updates and Quick Pick controls (`typescript.lspActions`)
- Added `typescript.startTsServer` and `typescript.stopTsServer` commands
- Added `typescript.statusBar.enabled` and `typescript.statusBar.showMode` settings
- Moved all settings under `Extensions → TS/JS`

## 1.0.0
- Initial release: `typescript-language-server` for TS / TSX / JS / JSX
- Inlay hints, suggest, format, preferences, tsserver
- Commands: restart server, project config, log help, reload JS projects
- Snippets for TypeScript and JavaScript
- Native (pkg/npm) and proot Alpine install paths