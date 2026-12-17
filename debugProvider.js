// debugProvider.js — Node.js / TypeScript DAP DebugAdapterDescriptorFactory,
// DebugConfigurationProvider, npm script debugging, and TS/Node Debug Doctor.

import { debug, window, workspace, commands, fs as msFs, terminalSwitch } from '@mscode/api';

const DEBUG_TYPES = ['node', 'pwa-node'];
const TS_EXT_RE = /\.(ts|tsx|mts|cts)$/i;
const JS_TS_EXT_RE = /\.(js|mjs|cjs|jsx|ts|tsx|mts|cts)$/i;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '']);

function stripFileScheme(p) {
  return String(p || '').replace(/^file:\/\//i, '');
}

function getWorkspaceRoot(folder) {
  if (folder) return stripFileScheme(typeof folder === 'string' ? folder : folder.uri || folder.path);
  const folders = workspace.workspaceFolders || [];
  const first = folders[0]?.uri || folders[0]?.path || workspace.workspacePath || '';
  return stripFileScheme(first);
}

function getActiveFilePath() {
  try {
    const editor = window.activeTextEditor;
    if (editor?.document?.filePath) return stripFileScheme(editor.document.filePath);
    if (editor?.document?.uri) return stripFileScheme(editor.document.uri);
  } catch (_) {}
  try {
    const active = window.tabGroups?.activeTabGroup?.activeTab;
    if (active?.filePath) return stripFileScheme(active.filePath);
  } catch (_) {}
  return '';
}

function joinPath(...parts) {
  return parts
    .filter(Boolean)
    .map((p, idx) => (idx === 0 ? String(p).replace(/\/+$/, '') : String(p).replace(/^\/+|\/+$/g, '')))
    .join('/');
}

async function readJsonSafe(filePath) {
  try {
    const raw = await msFs.readFile(filePath);
    if (!raw) return null;
    // Strip // and /* */ comments for tsconfig.json
    const cleaned = raw
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:\\])\/\/.*$/gm, '$1')
      .replace(/,\s*([}\]])/g, '$1');
    return JSON.parse(cleaned);
  } catch {
    return null;
  }
}

export function getInitialNodeConfigurations() {
  return [
    {
      type: 'node',
      request: 'launch',
      name: 'Debug Current JS/TS File',
      program: '${file}',
      cwd: '${workspaceFolder}',
      console: 'internalConsole',
      skipFiles: ['<node_internals>/**'],
    },
    {
      type: 'node',
      request: 'launch',
      name: 'Debug npm Script (dev)',
      runtimeExecutable: 'npm',
      runtimeArgs: ['run', 'dev'],
      cwd: '${workspaceFolder}',
      console: 'internalConsole',
    },
    {
      type: 'node',
      request: 'attach',
      name: 'Attach to Node.js (127.0.0.1:9229)',
      address: '127.0.0.1',
      port: 9229,
      restart: true,
    },
  ];
}

export async function resolveNodeDebugConfig(folder, config) {
  const wsRoot = getWorkspaceRoot(folder);
  const cfg = { ...(config || {}) };
  const tsCfg = workspace.getConfiguration?.('typescript');
  const tsRuntime = tsCfg?.get?.('debug.tsRuntime', 'auto') || 'auto';

  // Zero-config F5 / Play -> Debug on active JS/TS file
  if (!cfg.type && !cfg.request && !cfg.name) {
    const active = getActiveFilePath();
    if (!active || !JS_TS_EXT_RE.test(active)) {
      window.showErrorMessage(
        'Open a JavaScript or TypeScript file (.js, .mjs, .cjs, .ts, .tsx) to start zero-config debugging.',
      );
      return null;
    }
    cfg.type = 'node';
    cfg.request = 'launch';
    cfg.name = `Debug ${active.split('/').pop() || 'File'}`;
    cfg.program = active;
    cfg.cwd = wsRoot || active.slice(0, active.lastIndexOf('/')) || '.';
  }

  cfg.type = cfg.type || 'node';
  cfg.request = cfg.request || 'launch';

  // Security guard: enforce loopback-only attach hosts
  if (cfg.request === 'attach') {
    const rawHost = String(cfg.address || cfg.host || '127.0.0.1').trim().toLowerCase();
    if (!LOOPBACK_HOSTS.has(rawHost)) {
      window.showErrorMessage(
        `Blocked non-loopback Node debug attach host "${rawHost}". Only 127.0.0.1 / localhost is permitted.`,
      );
      return null;
    }
    cfg.address = '127.0.0.1';
    cfg.port = Number(cfg.port || 9229);
    return cfg;
  }

  // Launch defaults
  if (!cfg.program && !cfg.runtimeExecutable) {
    const active = getActiveFilePath();
    if (active) cfg.program = active;
  }
  if (!cfg.cwd && wsRoot) cfg.cwd = wsRoot;

  // TypeScript runtime strategy resolution
  const programStr = String(cfg.program || '');
  if (TS_EXT_RE.test(programStr) && !cfg.runtimeExecutable) {
    const runtimeArgs = Array.isArray(cfg.runtimeArgs) ? [...cfg.runtimeArgs] : [];

    if (tsRuntime === 'tsx') {
      cfg.runtimeExecutable = 'tsx';
    } else if (tsRuntime === 'ts-node') {
      if (!runtimeArgs.includes('ts-node/register')) {
        runtimeArgs.push('-r', 'ts-node/register');
      }
      cfg.runtimeArgs = runtimeArgs;
    } else if (tsRuntime === 'compiled' && wsRoot) {
      const tsconfig = await readJsonSafe(joinPath(wsRoot, 'tsconfig.json'));
      const outDir = tsconfig?.compilerOptions?.outDir;
      if (outDir && programStr.startsWith(wsRoot)) {
        const rootDir = tsconfig?.compilerOptions?.rootDir || 'src';
        const rel = programStr
          .slice(wsRoot.length)
          .replace(/^\/+/, '')
          .replace(new RegExp(`^${rootDir.replace(/^\.\//, '')}/`), '');
        const jsRel = rel.replace(TS_EXT_RE, '.js');
        cfg.program = joinPath(wsRoot, outDir, jsRel);
        cfg.sourceMaps = true;
      }
    } else if (tsRuntime === 'node-strip-types') {
      if (!runtimeArgs.includes('--experimental-strip-types')) {
        runtimeArgs.push('--experimental-strip-types');
      }
      cfg.runtimeArgs = runtimeArgs;
    }
    // `auto`: mono-node-debug.mjs auto-adds `--experimental-strip-types` on Node >= 22.6
  }

  return cfg;
}

export function registerNodeDebugging(context) {
  if (!debug || typeof debug.registerDebugAdapterDescriptorFactory !== 'function') {
    console.warn('[TypeScript] mscode.debug API unavailable; skipping Node DAP registration.');
    return [];
  }

  const disposables = [];

  const descriptorFactory = {
    createDebugAdapterDescriptor(session, executable) {
      const tsCfg = workspace.getConfiguration?.('typescript');
      const customAdapter = String(tsCfg?.get?.('debug.adapterPath', '') || '').trim();
      const execEnv = String(tsCfg?.get?.('debug.execEnvironment', 'proot') || 'proot');
      const adapterScript =
        customAdapter ||
        executable?.args?.[0] ||
        joinPath(context.extensionPath || '', 'adapters/mono-node-debug.mjs');

      const options = {
        cwd: session.workspaceFolder || session.configuration?.cwd,
        execType: execEnv === 'auto' ? 'proot' : execEnv,
      };

      if (typeof debug.DebugAdapterExecutable === 'function') {
        return new debug.DebugAdapterExecutable('node', [adapterScript], options);
      }
      return {
        type: 'executable',
        command: 'node',
        args: [adapterScript],
        options,
      };
    },
  };

  const configProvider = {
    provideDebugConfigurations() {
      return getInitialNodeConfigurations();
    },
    resolveDebugConfiguration(folder, config) {
      return resolveNodeDebugConfig(folder, config);
    },
  };

  for (const debugType of DEBUG_TYPES) {
    disposables.push(debug.registerDebugAdapterDescriptorFactory(debugType, descriptorFactory));
    disposables.push(debug.registerDebugConfigurationProvider(debugType, configProvider));
  }

  // Command: Debug Active JS/TS File
  disposables.push(
    commands.registerCommand('typescript.debug.currentFile', async () => {
      const wsRoot = getWorkspaceRoot();
      const active = getActiveFilePath();
      if (!active || !JS_TS_EXT_RE.test(active)) {
        window.showErrorMessage('Open a JavaScript or TypeScript file first.');
        return;
      }
      await debug.startDebugging(wsRoot || undefined, {
        type: 'node',
        request: 'launch',
        name: `Debug ${active.split('/').pop() || 'File'}`,
        program: active,
        cwd: wsRoot || active.slice(0, active.lastIndexOf('/')) || '.',
      });
    }),
  );

  // Command: Debug npm Script (reads package.json scripts)
  disposables.push(
    commands.registerCommand('typescript.debug.npmScript', async () => {
      const wsRoot = getWorkspaceRoot();
      if (!wsRoot) {
        window.showErrorMessage('Open a workspace folder with a package.json to debug npm scripts.');
        return;
      }
      const pkg = await readJsonSafe(joinPath(wsRoot, 'package.json'));
      const scripts = pkg?.scripts && typeof pkg.scripts === 'object' ? Object.entries(pkg.scripts) : [];
      if (scripts.length === 0) {
        window.showErrorMessage('No "scripts" found in workspace package.json.');
        return;
      }
      const picked = await window.showQuickPick?.(
        scripts.map(([name, cmd]) => ({
          id: name,
          label: `$(debug-alt) ${name}`,
          description: String(cmd),
        })),
        { placeHolder: 'Select an npm script to debug' },
      );
      if (!picked) return;
      await debug.startDebugging(wsRoot, {
        type: 'node',
        request: 'launch',
        name: `npm run ${picked.id}`,
        runtimeExecutable: 'npm',
        runtimeArgs: ['run', picked.id],
        cwd: wsRoot,
      });
    }),
  );

  // Command: Attach to Node.js Inspector (Loopback)
  disposables.push(
    commands.registerCommand('typescript.debug.attachLoopback', async () => {
      const wsRoot = getWorkspaceRoot();
      const rawPort = await window.showInputBox?.({
        prompt: 'Node.js Inspector Port on 127.0.0.1 (e.g. 9229)',
        value: '9229',
      });
      if (rawPort === undefined) return;
      const port = Number.parseInt(String(rawPort).trim(), 10);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        window.showErrorMessage('Enter a valid port number between 1 and 65535.');
        return;
      }
      await debug.startDebugging(wsRoot || undefined, {
        type: 'node',
        request: 'attach',
        name: `Attach Node (127.0.0.1:${port})`,
        address: '127.0.0.1',
        port,
      });
    }),
  );

  // Command: TS/Node Debug Doctor
  disposables.push(
    commands.registerCommand('typescript.debug.doctor', async () => {
      const out = window.createOutputChannel?.('TS/JS Debug Doctor');
      out?.show?.(true);
      const log = (line) => out?.appendLine?.(line);
      const wsRoot = getWorkspaceRoot();
      const adapterPath = joinPath(context.extensionPath || '', 'adapters/mono-node-debug.mjs');

      log('=== Mono Studio TS/JS Debug Doctor ===');
      log(`Workspace: ${wsRoot || '(none)'}`);
      log(`Bundled DAP Adapter: ${adapterPath}`);

      if (terminalSwitch?.run) {
        try {
          const check = await terminalSwitch.run(
            'node -v; command -v npm || true; command -v tsx || true; command -v ts-node || true',
            { preferred: 'proot' },
          );
          log('\n[Runtime Environment]');
          log(String(check?.stdout || check?.output || '(no output)').trim());
        } catch (err) {
          log(`\n[Runtime Check Error] ${err?.message || err}`);
        }
      } else {
        log('\n[Runtime Check] terminalSwitch unavailable in current host.');
      }

      if (wsRoot) {
        const tsconfig = await readJsonSafe(joinPath(wsRoot, 'tsconfig.json'));
        if (tsconfig) {
          const sm = Boolean(tsconfig.compilerOptions?.sourceMap || tsconfig.compilerOptions?.inlineSourceMap);
          log(`\n[tsconfig.json] Found (sourceMap=${sm}, outDir=${tsconfig.compilerOptions?.outDir || '(unset)'})`);
          if (!sm) {
            log('  Tip: Enable "sourceMap": true in tsconfig.json for compiled TS breakpoint mapping.');
          }
        } else {
          log('\n[tsconfig.json] Not found (Node >= 22.6 --experimental-strip-types or tsx recommended for .ts files).');
        }
      }

      log('\n=== Doctor Check Complete ===');
      window.showInformationMessage('TS/JS Debug Doctor report written to Output → "TS/JS Debug Doctor".');
    }),
  );

  return disposables;
}
