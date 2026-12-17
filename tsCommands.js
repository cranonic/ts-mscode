// tsCommands.js — Real implementations for TS/JS project navigation, SDK version switching,
// TS server log viewer, and source import/fix actions (VS Code parity).

import { window, workspace, commands, fs as msFs, termis } from '@mscode/api';
import { TS_JS_LANGS } from './serverConfig.js';

function stripFileScheme(p) {
  return String(p || '').replace(/^file:\/\//i, '');
}

function getWorkspaceRoot() {
  const folders = workspace.workspaceFolders || [];
  const first = folders[0]?.uri || folders[0]?.path || workspace.workspacePath || '';
  return stripFileScheme(first).replace(/\/+$/, '');
}

function getActiveFilePath() {
  try {
    const ed = window.activeTextEditor;
    if (ed?.document?.filePath) return stripFileScheme(ed.document.filePath);
    if (ed?.document?.uri) return stripFileScheme(ed.document.uri);
  } catch (_) {}
  try {
    const active = window.tabGroups?.activeTabGroup?.activeTab;
    if (active?.filePath) return stripFileScheme(active.filePath);
  } catch (_) {}
  return '';
}

function dirnameOf(p) {
  const idx = p.lastIndexOf('/');
  return idx > 0 ? p.slice(0, idx) : '';
}

async function fileExists(p) {
  try {
    if (typeof msFs?.exists === 'function') return await msFs.exists(p);
    await msFs.readFile(p);
    return true;
  } catch {
    return false;
  }
}

async function openFileInEditor(filePath) {
  try {
    if (typeof window.openDocument === 'function') {
      await window.openDocument(filePath);
      return true;
    }
  } catch (_) {}
  try {
    if (typeof window.tabs?.openFile === 'function') {
      await window.tabs.openFile(filePath);
      return true;
    }
  } catch (_) {}
  try {
    await commands.executeCommand('workbench.action.openFile', filePath);
    return true;
  } catch (_) {}
  return false;
}

/**
 * Pure fallback import sorter/deduplicator for JS/TS files when LSP codeAction isn't available.
 * Groups side-effect imports, external package imports, and relative imports cleanly.
 */
export function organizeImportsText(sourceText) {
  const lines = sourceText.split('\n');
  let blockStart = -1;
  let blockEnd = -1;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (blockStart === -1) {
      if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith("'use ") || trimmed.startsWith('"use ')) {
        continue;
      }
      if (/^import\s+/.test(trimmed)) {
        blockStart = i;
        blockEnd = i;
      } else {
        break;
      }
    } else if (/^import\s+/.test(trimmed)) {
      blockEnd = i;
    } else if (!trimmed) {
      continue;
    } else {
      break;
    }
  }

  if (blockStart === -1) return sourceText;

  const importLines = [];
  for (let i = blockStart; i <= blockEnd; i++) {
    const t = lines[i].trim();
    if (/^import\s+/.test(t)) importLines.push(lines[i]);
  }
  if (importLines.length <= 1) return sourceText;

  // Deduplicate exact lines
  const unique = Array.from(new Set(importLines));
  const getSpecifier = (line) => {
    const m = /from\s+['"]([^'"]+)['"]|^import\s+['"]([^'"]+)['"]/.exec(line);
    return m ? m[1] || m[2] || '' : '';
  };

  const classify = (line) => {
    if (/^import\s+['"]/.test(line.trim())) return 0; // side-effect
    const spec = getSpecifier(line);
    if (spec.startsWith('node:')) return 1;
    if (!spec.startsWith('.') && !spec.startsWith('/')) return 2; // external/alias
    return 3; // relative
  };

  unique.sort((a, b) => {
    const ca = classify(a);
    const cb = classify(b);
    if (ca !== cb) return ca - cb;
    return getSpecifier(a).localeCompare(getSpecifier(b));
  });

  const nextLines = [...lines.slice(0, blockStart), ...unique, ...lines.slice(blockEnd + 1)];
  return nextLines.join('\n');
}

export function registerTsParityCommands(renderStatus, getLastState) {
  const disposables = [];

  // 1. Real Go to Project Configuration (walks up from active file to workspace root)
  disposables.push(
    commands.registerCommand('typescript.goToProjectConfig', async () => {
      const wsRoot = getWorkspaceRoot();
      const activeFile = getActiveFilePath();
      const candidates = ['tsconfig.json', 'jsconfig.json'];

      let dir = activeFile ? dirnameOf(activeFile) : wsRoot;
      while (dir) {
        for (const name of candidates) {
          const full = `${dir}/${name}`;
          if (await fileExists(full)) {
            const opened = await openFileInEditor(full);
            if (!opened) window.showInformationMessage(`Found project config: ${full}`);
            return;
          }
        }
        if (!wsRoot || dir === wsRoot || dir === '/') break;
        const parent = dirnameOf(dir);
        if (!parent || parent === dir) break;
        dir = parent;
      }

      if (!wsRoot) {
        window.showErrorMessage('No workspace folder open.');
        return;
      }

      const choice = await window.showQuickPick?.(
        [
          { id: 'create-ts', label: 'Create tsconfig.json', description: `${wsRoot}/tsconfig.json` },
          { id: 'create-js', label: 'Create jsconfig.json', description: `${wsRoot}/jsconfig.json` },
        ],
        { placeHolder: 'No tsconfig.json or jsconfig.json found. Create one?' },
      );
      if (!choice) return;

      const targetName = choice.id === 'create-js' ? 'jsconfig.json' : 'tsconfig.json';
      const targetPath = `${wsRoot}/${targetName}`;
      const starter =
        choice.id === 'create-js'
          ? {
              compilerOptions: {
                module: 'ESNext',
                moduleResolution: 'Bundler',
                target: 'ES2022',
                checkJs: true,
              },
              exclude: ['node_modules', 'dist'],
            }
          : {
              compilerOptions: {
                target: 'ES2022',
                module: 'ESNext',
                moduleResolution: 'Bundler',
                strict: true,
                sourceMap: true,
                esModuleInterop: true,
                skipLibCheck: true,
              },
              include: ['src'],
            };

      await msFs.writeJson(targetPath, starter, 2);
      await openFileInEditor(targetPath);
      window.showInformationMessage(`Created ${targetName}`);
    }),
  );

  // 2. Real Select TypeScript Version (Bundled Web Worker vs Workspace node_modules/typescript vs Custom)
  disposables.push(
    commands.registerCommand('typescript.selectTypeScriptVersion', async () => {
      const cfg = workspace.getConfiguration?.('typescript');
      const wsRoot = getWorkspaceRoot();
      const currentMode = cfg?.get?.('server.mode', 'web-worker') || 'web-worker';
      const currentTsdk = String(cfg?.get?.('tsdk', '') || '');

      let workspaceTsVersion = '';
      const wsTsLib = wsRoot ? `${wsRoot}/node_modules/typescript/lib` : '';
      if (wsRoot) {
        try {
          const pkg = await msFs.readJson(`${wsRoot}/node_modules/typescript/package.json`);
          if (pkg?.version) workspaceTsVersion = String(pkg.version);
        } catch {
          /* not installed in workspace */
        }
      }

      const items = [
        {
          id: 'bundled',
          label: 'Use Mono Studio Built-in TypeScript (Web Worker)',
          description: currentMode === 'web-worker' ? 'Active' : 'Fast, offline, mobile-friendly',
        },
        {
          id: 'terminal-global',
          label: 'Use Terminal Global TypeScript (typescript-language-server)',
          description: currentMode === 'terminal' && !currentTsdk ? 'Active' : 'Runs in Alpine/native terminal',
        },
      ];

      if (workspaceTsVersion) {
        items.splice(1, 0, {
          id: 'workspace',
          label: `Use Workspace TypeScript (${workspaceTsVersion})`,
          description: currentTsdk === wsTsLib ? `Active · ${wsTsLib}` : wsTsLib,
        });
      }

      items.push({
        id: 'custom',
        label: 'Set Custom typescript.tsdk Path…',
        description: currentTsdk || 'Point to a folder containing tsserver.js',
      });

      const picked = await window.showQuickPick?.(items, {
        placeHolder: 'Select TypeScript Version for Language Features',
      });
      if (!picked) return;

      if (picked.id === 'bundled') {
        cfg?.update?.('server.mode', 'web-worker');
        cfg?.update?.('tsdk', '');
      } else if (picked.id === 'workspace') {
        cfg?.update?.('server.mode', 'terminal');
        cfg?.update?.('tsdk', wsTsLib);
      } else if (picked.id === 'terminal-global') {
        cfg?.update?.('server.mode', 'terminal');
        cfg?.update?.('tsdk', '');
      } else if (picked.id === 'custom') {
        const entered = await window.showInputBox?.({
          prompt: 'Path to TypeScript lib folder (containing tsserver.js)',
          value: currentTsdk,
        });
        if (entered === undefined) return;
        cfg?.update?.('server.mode', 'terminal');
        cfg?.update?.('tsdk', entered.trim());
      }

      renderStatus(getLastState());
      await commands.executeCommand('typescript.restartTsServer');
    }),
  );

  // 3. Real Open TS Server Log (opens Output panel + offers verbosity toggle)
  disposables.push(
    commands.registerCommand('typescript.openTsServerLog', async () => {
      const cfg = workspace.getConfiguration?.('typescript');
      const level = cfg?.get?.('tsserver.log', 'off') || 'off';
      if (level === 'off') {
        const picked = await window.showQuickPick?.(
          [
            { id: 'verbose', label: 'Enable Verbose Logging & Restart TS Server' },
            { id: 'terse', label: 'Enable Terse Logging & Restart TS Server' },
            { id: 'open-only', label: 'Open Output Panel Without Changing Log Level' },
          ],
          { placeHolder: 'typescript.tsserver.log is currently "off"' },
        );
        if (!picked) return;
        if (picked.id === 'verbose' || picked.id === 'terse') {
          cfg?.update?.('tsserver.log', picked.id);
          await commands.executeCommand('typescript.restartTsServer');
        }
      }
      try {
        termis?.open?.('output');
      } catch (_) {}
      const out = window.createOutputChannel?.('LSP: Ts');
      out?.show?.(true);
    }),
  );

  // 4. Source Actions: Organize Imports / Sort Imports / Remove Unused Imports / Fix All
  const registerSourceAction = (cmdId, actionKind, label) => {
    disposables.push(
      commands.registerCommand(cmdId, async () => {
        try {
          await commands.executeCommand('editor.action.sourceAction', {
            kind: actionKind,
            apply: 'first',
          });
          return;
        } catch {
          /* fall back to direct import organizer for organize/sort */
        }

        if (cmdId === 'typescript.organizeImports' || cmdId === 'typescript.sortImports') {
          const active = getActiveFilePath();
          if (!active) {
            window.showErrorMessage('Open a JS/TS file to organize imports.');
            return;
          }
          try {
            const raw = await msFs.readFile(active);
            const next = organizeImportsText(raw);
            if (next !== raw) {
              await msFs.writeFile(active, next);
              window.showInformationMessage(`${label} applied.`);
            } else {
              window.showInformationMessage('Imports are already organized.');
            }
            return;
          } catch (err) {
            window.showErrorMessage(`${label} failed: ${err?.message || err}`);
            return;
          }
        }
        window.showInformationMessage(
          `${label}: trigger Quick Fix (Ctrl+.) while ${TS_JS_LANGS.join('/')} LSP is active.`,
        );
      }),
    );
  };

  registerSourceAction('typescript.organizeImports', 'source.organizeImports', 'Organize Imports');
  registerSourceAction('typescript.sortImports', 'source.sortImports', 'Sort Imports');
  registerSourceAction(
    'typescript.removeUnusedImports',
    'source.removeUnusedImports',
    'Remove Unused Imports',
  );
  registerSourceAction('typescript.fixAll', 'source.fixAll.ts', 'Fix All Auto-fixable Problems');

  return disposables;
}
