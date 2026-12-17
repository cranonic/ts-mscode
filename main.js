// main.js — TypeScript & JavaScript Language Features + Node.js/TS DAP Debugger
// (Web Worker LSP + Alpine/native typescript-language-server + zero-dep Node DAP adapter)

import { window, lsp, commands, workspace } from '@mscode/api';
import {
  TS_JS_LANGS,
  buildServerConfig,
  resolveTsOptions,
} from './serverConfig.js';
import { registerNodeDebugging } from './debugProvider.js';
import { registerTsParityCommands } from './tsCommands.js';

export { TS_JS_LANGS, buildServerConfig, resolveTsOptions };

export function activate(context) {
  console.log('[TypeScript] Activating — registering TS/JS LSP & Node/TS DAP debugger…');

  const config = buildServerConfig();
  const registration = lsp.registerServer(TS_JS_LANGS, config);

  if (registration && typeof registration.dispose === 'function') {
    context.subscriptions.push(registration);
  } else {
    context.subscriptions.push({
      dispose: () => {
        try {
          lsp.unregisterServer(TS_JS_LANGS);
        } catch (_) {}
      },
    });
  }

  // ── Node.js / TypeScript DAP Debugging ───────────────────────────────────
  const debugDisposables = registerNodeDebugging(context);
  for (const d of debugDisposables) {
    if (d && typeof d.dispose === 'function') context.subscriptions.push(d);
  }

  // ── Status Bar LSP Indicator ─────────────────────────────────────────────
  const tsWhen =
    "activeTabType == 'code' && editorLangId == 'typescript' || " +
    "activeTabType == 'code' && editorLangId == 'typescriptreact' || " +
    "activeTabType == 'code' && editorLangId == 'javascript' || " +
    "activeTabType == 'code' && editorLangId == 'javascriptreact'";

  const langBadge = (langId) => {
    if (langId === 'javascript') return 'JS';
    if (langId === 'javascriptreact') return 'JSX';
    if (langId === 'typescriptreact') return 'TSX';
    return 'TS';
  };

  const getStatusCfg = () => {
    const cfg = workspace.getConfiguration?.('typescript');
    return {
      enabled: cfg?.get?.('statusBar.enabled', true) !== false,
      showMode: cfg?.get?.('statusBar.showMode', true) !== false,
      mode: cfg?.get?.('server.mode', 'web-worker') || 'web-worker',
    };
  };

  let lastState = { languageId: 'typescript', state: 'ready', detail: '' };
  const initialCfg = getStatusCfg();

  const statusItem = window.statusBar?.registerItem?.({
    id: 'ts-lsp-status',
    alignment: 'right',
    priority: 55,
    icon: 'code',
    label: '{TS}',
    tooltip: 'TypeScript / JavaScript Language Server & Debugger (Click for controls)',
    when: tsWhen,
    hidden: !initialCfg.enabled,
    command: 'typescript.lspActions',
  });
  if (statusItem) context.subscriptions.push(statusItem);

  const renderStatus = (detail) => {
    if (!statusItem?.update) return;
    const cfg = getStatusCfg();
    if (!cfg.enabled) {
      statusItem.update({ hidden: true });
      return;
    }
    const badge = langBadge(detail?.languageId || 'typescript');
    const modeTag = cfg.showMode ? (cfg.mode === 'terminal' ? ' Term' : '') : '';
    const state = detail?.state || 'ready';

    if (state === 'starting') {
      statusItem.update({
        hidden: false,
        label: `{${badge}} Starting…`,
        icon: 'sync',
        spin: true,
        color: undefined,
        tooltip: `Starting ${badge} Language Server…`,
      });
    } else if (state === 'stopped') {
      statusItem.update({
        hidden: false,
        label: `{${badge}} Off`,
        icon: 'debug-stop',
        spin: false,
        color: undefined,
        tooltip: `${badge} Language Server Stopped (Click for options)`,
      });
    } else if (state === 'error') {
      statusItem.update({
        hidden: false,
        label: `{${badge}} Error`,
        icon: 'error',
        spin: false,
        color: 'var(--ms-error, #f14c4c)',
        tooltip: detail?.detail || `${badge} Language Server Error`,
      });
    } else {
      statusItem.update({
        hidden: false,
        label: `{${badge}${modeTag}}`,
        icon: 'code',
        spin: false,
        color: undefined,
        tooltip: detail?.detail || `${badge} Language Server Ready (${cfg.mode})`,
      });
    }
  };

  const onLspStatusChanged = (ev) => {
    const detail = ev?.detail;
    if (!detail || !TS_JS_LANGS.includes(detail.languageId)) return;
    lastState = detail;
    renderStatus(detail);
  };

  if (typeof globalThis.window !== 'undefined' && typeof globalThis.window.addEventListener === 'function') {
    globalThis.window.addEventListener('ms-lsp-status-changed', onLspStatusChanged);
    context.subscriptions.push({
      dispose: () => globalThis.window.removeEventListener('ms-lsp-status-changed', onLspStatusChanged),
    });
  }

  const configSub = workspace.onDidChangeConfiguration?.(() => {
    renderStatus(lastState);
  });
  if (configSub && typeof configSub.dispose === 'function') {
    context.subscriptions.push(configSub);
  }

  // ── Core LSP Lifecycle Commands ──────────────────────────────────────────
  const startCmd = commands.registerCommand('typescript.startTsServer', async () => {
    renderStatus({ ...lastState, state: 'starting' });
    const reg = lsp.registerServer(TS_JS_LANGS, buildServerConfig());
    if (reg && typeof reg.dispose === 'function') context.subscriptions.push(reg);
    try {
      await lsp.startServer?.('typescript');
    } catch (_) {}
    try {
      globalThis.window?.dispatchEvent?.(
        new CustomEvent('ms-lsp-start', { detail: { langs: TS_JS_LANGS } }),
      );
    } catch (_) {}
    window.showInformationMessage('TypeScript language server starting…');
  });

  const stopCmd = commands.registerCommand('typescript.stopTsServer', () => {
    try {
      if (typeof lsp.stopServer === 'function') {
        for (const lang of TS_JS_LANGS) lsp.stopServer(lang);
      }
      globalThis.window?.dispatchEvent?.(
        new CustomEvent('ms-lsp-stop', { detail: { langs: TS_JS_LANGS } }),
      );
    } catch (_) {}
    renderStatus({ ...lastState, state: 'stopped' });
    window.showInformationMessage('TypeScript language server stopped.');
  });

  const restartCmd = commands.registerCommand('typescript.restartTsServer', () => {
    renderStatus({ ...lastState, state: 'starting' });
    try {
      if (typeof lsp.stopServer === 'function') {
        for (const lang of TS_JS_LANGS) lsp.stopServer(lang);
      }
      lsp.unregisterServer(TS_JS_LANGS);
    } catch (_) {}

    const reg = lsp.registerServer(TS_JS_LANGS, buildServerConfig());
    if (reg && reg.dispose) context.subscriptions.push(reg);

    try {
      globalThis.window?.dispatchEvent?.(
        new CustomEvent('ms-lsp-restart', { detail: { langs: TS_JS_LANGS } }),
      );
    } catch (_) {}

    window.showInformationMessage('TypeScript language server restarting…');
  });

  const toggleModeCmd = commands.registerCommand('typescript.selectServerMode', () => {
    const cfg = workspace.getConfiguration?.('typescript');
    const current = cfg?.get?.('server.mode', 'web-worker') || 'web-worker';
    const next = current === 'terminal' ? 'web-worker' : 'terminal';
    if (typeof cfg?.update === 'function') {
      cfg.update('server.mode', next);
    }
    try {
      globalThis.window?.dispatchEvent?.(
        new CustomEvent('ms-lsp-restart', { detail: { langs: TS_JS_LANGS, mode: next } }),
      );
    } catch (_) {}
    renderStatus(lastState);
    window.showInformationMessage(
      next === 'terminal'
        ? 'TypeScript LSP switched to Terminal mode (typescript-language-server in Alpine/native).'
        : 'TypeScript LSP switched to Built-in Web Worker mode.',
    );
  });

  const reloadJsCmd = commands.registerCommand('javascript.reloadProjects', () => {
    commands.executeCommand('typescript.restartTsServer');
  });

  // ── Real TS/JS Parity Commands ───────────────────────────────────────────
  const parityDisposables = registerTsParityCommands(renderStatus, () => lastState);

  const lspActionsCmd = commands.registerCommand('typescript.lspActions', async () => {
    const cfg = workspace.getConfiguration?.('typescript');
    const mode = cfg?.get?.('server.mode', 'web-worker') || 'web-worker';
    const picked = await window.showQuickPick?.(
      [
        {
          id: 'debug-file',
          label: 'Debug Current JS/TS File',
          leftIcon: 'debug-alt',
          description: 'Launch Node.js DAP debugger',
        },
        {
          id: 'debug-npm',
          label: 'Debug npm Script…',
          leftIcon: 'debug-start',
          description: 'Pick a script from package.json',
        },
        {
          id: 'debug-attach',
          label: 'Attach to Node.js Inspector…',
          leftIcon: 'plug',
          description: '127.0.0.1:9229',
        },
        {
          id: 'organize',
          label: 'Organize Imports',
          leftIcon: 'list-ordered',
          description: 'Sort & deduplicate imports',
        },
        {
          id: 'restart',
          label: 'Restart TS Server',
          leftIcon: 'refresh',
          description: `Current mode: ${mode}`,
        },
        {
          id: 'mode',
          label: 'Switch Server Mode',
          leftIcon: 'arrow-swap',
          description: mode === 'terminal' ? 'Switch to Web Worker' : 'Switch to Terminal',
        },
        {
          id: 'config',
          label: 'Go to Project Config',
          leftIcon: 'json',
          description: 'Open or create tsconfig.json / jsconfig.json',
        },
        {
          id: 'version',
          label: 'Select TypeScript Version',
          leftIcon: 'versions',
          description: 'Bundled, Workspace, or custom TSDK',
        },
        {
          id: 'log',
          label: 'Open TS Server Log',
          leftIcon: 'output',
          description: 'Inspect LSP output & verbosity',
        },
        {
          id: 'doctor',
          label: 'TS/JS Debug Doctor',
          leftIcon: 'heart',
          description: 'Check Node, TS runtime, and source maps',
        },
      ],
      { placeHolder: 'TypeScript / JavaScript Controls' },
    );
    if (!picked) return;
    const cmdMap = {
      'debug-file': 'typescript.debug.currentFile',
      'debug-npm': 'typescript.debug.npmScript',
      'debug-attach': 'typescript.debug.attachLoopback',
      organize: 'typescript.organizeImports',
      restart: 'typescript.restartTsServer',
      mode: 'typescript.selectServerMode',
      config: 'typescript.goToProjectConfig',
      version: 'typescript.selectTypeScriptVersion',
      log: 'typescript.openTsServerLog',
      doctor: 'typescript.debug.doctor',
    };
    const cmdId = cmdMap[picked.id];
    if (cmdId) void commands.executeCommand(cmdId);
  });

  context.subscriptions.push(
    startCmd,
    stopCmd,
    restartCmd,
    toggleModeCmd,
    reloadJsCmd,
    lspActionsCmd,
    ...parityDisposables,
  );

  console.log('[TypeScript] LSP + Node/TS DAP debugger ready for', TS_JS_LANGS.join(', '));
}

export function deactivate() {
  try {
    lsp.unregisterServer(TS_JS_LANGS);
  } catch (_) {}
  console.log('[TypeScript] Deactivated.');
}
