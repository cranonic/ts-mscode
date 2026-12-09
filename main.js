// main.js — TypeScript & JavaScript Language Features (Web Worker LSP + Alpine/native typescript-language-server)

import { window, lsp, commands, workspace } from '@mscode/api';
import {
  TS_JS_LANGS,
  buildServerConfig,
  resolveTsOptions,
} from './serverConfig.js';

export { TS_JS_LANGS, buildServerConfig, resolveTsOptions };

export function activate(context) {
  console.log('[TypeScript] Activating — registering TS/JS LSP (Web Worker / Terminal)…');

  const config = buildServerConfig();
  const registration = lsp.registerServer(TS_JS_LANGS, config);

  if (registration && typeof registration.dispose === 'function') {
    context.subscriptions.push(registration);
  } else {
    context.subscriptions.push({
      dispose: () => {
        try { lsp.unregisterServer(TS_JS_LANGS); } catch (_) {}
      },
    });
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
    tooltip: 'TypeScript / JavaScript Language Server (Click for controls)',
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

  // ── Commands ─────────────────────────────────────────────────────────────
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

  const goToConfigCmd = commands.registerCommand('typescript.goToProjectConfig', async () => {
    const folders = workspace.workspaceFolders || [];
    const root = folders[0]?.uri || workspace.workspacePath || '';
    if (!root) {
      window.showErrorMessage('No workspace folder open.');
      return;
    }
    const base = String(root).replace(/^file:\/\//, '');
    window.showInformationMessage(`Look for tsconfig.json / jsconfig.json under: ${base}`);
  });

  const selectVersionCmd = commands.registerCommand('typescript.selectTypeScriptVersion', () => {
    const cfg = workspace.getConfiguration?.('typescript');
    const mode = cfg?.get?.('server.mode', 'web-worker') || 'web-worker';
    const tsdk = cfg?.get?.('tsdk', '') || '';
    if (mode !== 'terminal') {
      window.showInformationMessage(
        'Using bundled TypeScript LanguageService (Web Worker mode). Change typescript.server.mode to "terminal" for external typescript-language-server.',
      );
      return;
    }
    window.showInformationMessage(
      tsdk
        ? `Using TypeScript from: ${tsdk}`
        : 'Using npm global / workspace TypeScript in terminal (set typescript.tsdk to override).',
    );
  });

  const openLogCmd = commands.registerCommand('typescript.openTsServerLog', () => {
    window.showInformationMessage(
      'See Output → "LSP: Ts". Set typescript.tsserver.log to terse/verbose, then Restart TS Server.',
    );
  });

  const reloadJsCmd = commands.registerCommand('javascript.reloadProjects', () => {
    commands.executeCommand('typescript.restartTsServer');
  });

  const lspActionsCmd = commands.registerCommand('typescript.lspActions', async () => {
    const cfg = workspace.getConfiguration?.('typescript');
    const mode = cfg?.get?.('server.mode', 'web-worker') || 'web-worker';
    const picked = await window.showQuickPick?.(
      [
        {
          id: 'restart',
          label: 'Restart TS Server',
          leftIcon: 'refresh',
          description: `Current mode: ${mode}`,
        },
        {
          id: 'start',
          label: 'Start TS Server',
          leftIcon: 'play',
          description: 'Start or resume TypeScript/JavaScript LSP',
        },
        {
          id: 'stop',
          label: 'Stop TS Server',
          leftIcon: 'debug-stop',
          description: 'Stop active TypeScript/JavaScript LSP session',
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
          description: 'tsconfig.json / jsconfig.json',
        },
        {
          id: 'version',
          label: 'Select TypeScript Version',
          leftIcon: 'versions',
          description: 'Inspect bundled or custom TypeScript SDK',
        },
        {
          id: 'log',
          label: 'Open TS Server Log',
          leftIcon: 'output',
          description: 'View LSP output details',
        },
      ],
      { placeHolder: 'TypeScript / JavaScript Language Server' },
    );
    if (!picked) return;
    const cmdMap = {
      restart: 'typescript.restartTsServer',
      start: 'typescript.startTsServer',
      stop: 'typescript.stopTsServer',
      mode: 'typescript.selectServerMode',
      config: 'typescript.goToProjectConfig',
      version: 'typescript.selectTypeScriptVersion',
      log: 'typescript.openTsServerLog',
    };
    const cmdId = cmdMap[picked.id];
    if (cmdId) void commands.executeCommand(cmdId);
  });

  context.subscriptions.push(
    startCmd,
    stopCmd,
    restartCmd,
    toggleModeCmd,
    goToConfigCmd,
    selectVersionCmd,
    openLogCmd,
    reloadJsCmd,
    lspActionsCmd,
  );

  console.log('[TypeScript] registerServer & status bar ready for', TS_JS_LANGS.join(', '));
}

export function deactivate() {
  try {
    lsp.unregisterServer(TS_JS_LANGS);
  } catch (_) {}
  console.log('[TypeScript] Deactivated.');
}
