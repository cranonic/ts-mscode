#!/usr/bin/env node
// adapters/mono-node-debug.mjs
// Zero-dependency Node.js Debug Adapter Protocol (DAP) <-> V8 Inspector (CDP) bridge.
// Supports launch (.js/.mjs/.cjs/.ts/.tsx/.mts/.cts + npm scripts) & loopback-only attach.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  assertLoopbackHost,
  DapStdioServer,
  fetchInspectorUrl,
  LoopbackCdpClient,
} from './loopback-cdp.mjs';

function normalizeFsPath(p) {
  if (!p) return '';
  if (/^file:\/\//i.test(p)) {
    try {
      return fileURLToPath(p);
    } catch {
      return decodeURIComponent(p.replace(/^file:\/\//i, ''));
    }
  }
  return path.resolve(p);
}

function canonicalFileKey(filePath) {
  const norm = normalizeFsPath(filePath);
  if (!norm) return '';
  return norm.replace(/^\/storage\/(?:emulated\/\d+|self\/primary)(?=\/|$)/i, '/sdcard');
}

function getPathVariants(filePath) {
  const norm = normalizeFsPath(filePath);
  if (!norm) return [];
  const seeds = new Set([norm]);
  try {
    seeds.add(fs.realpathSync(norm));
  } catch {
    /* file may not exist yet */
  }
  const expanded = new Set();
  for (const s of seeds) {
    expanded.add(s);
    if (/^\/sdcard(?:\/|$)/i.test(s)) {
      expanded.add(s.replace(/^\/sdcard(?=\/|$)/i, '/storage/emulated/0'));
      expanded.add(s.replace(/^\/sdcard(?=\/|$)/i, '/storage/self/primary'));
    } else if (/^\/storage\/(?:emulated\/\d+|self\/primary)(?:\/|$)/i.test(s)) {
      const rest = s.replace(/^\/storage\/(?:emulated\/\d+|self\/primary)/i, '');
      expanded.add(`/sdcard${rest}`);
      expanded.add(`/storage/emulated/0${rest}`);
      expanded.add(`/storage/self/primary${rest}`);
    }
  }
  const urlsAndPaths = new Set();
  for (const p of expanded) {
    urlsAndPaths.add(p);
    try {
      urlsAndPaths.add(pathToFileURL(p).href);
    } catch {
      /* ignore */
    }
  }
  return Array.from(urlsAndPaths);
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function formatRemoteObject(obj) {
  if (!obj) return { value: 'undefined', type: 'undefined', expandable: false };
  if (obj.type === 'undefined') return { value: 'undefined', type: 'undefined', expandable: false };
  if (obj.subtype === 'null') return { value: 'null', type: 'null', expandable: false };
  if (obj.type === 'string') return { value: JSON.stringify(obj.value), type: 'string', expandable: false };
  if (obj.type === 'number' || obj.type === 'boolean' || obj.type === 'bigint') {
    return { value: String(obj.description ?? obj.value), type: obj.type, expandable: false };
  }
  if (obj.type === 'symbol') return { value: obj.description || 'Symbol()', type: 'symbol', expandable: false };
  if (obj.type === 'function') {
    return {
      value: (obj.description || 'function').split('\n')[0].slice(0, 80),
      type: 'function',
      expandable: Boolean(obj.objectId),
    };
  }
  return {
    value: obj.description || obj.className || 'Object',
    type: obj.subtype || obj.className || obj.type,
    expandable: Boolean(obj.objectId),
  };
}

function supportsNodeStripTypes() {
  const [major, minor] = process.versions.node.split('.').map((n) => Number.parseInt(n, 10));
  return major > 22 || (major === 22 && minor >= 6);
}

function buildLaunchCommand(args) {
  const program = args.program ? String(args.program) : '';
  const cwd = args.cwd ? String(args.cwd) : program ? path.dirname(program) : process.cwd();
  const userArgs = Array.isArray(args.args) ? args.args.map(String) : [];
  const runtimeArgs = Array.isArray(args.runtimeArgs) ? args.runtimeArgs.map(String) : [];
  const isTs = /\.(ts|tsx|mts|cts)$/i.test(program);

  if (args.runtimeExecutable && args.runtimeExecutable !== 'node') {
    return {
      command: String(args.runtimeExecutable),
      spawnArgs: [...runtimeArgs, ...(program ? [program] : []), ...userArgs],
      cwd,
      useNodeOptionsInspect: true,
    };
  }

  const inspectFlag = args.noDebug ? [] : ['--inspect-brk=127.0.0.1:0'];
  const tsArgs = [];
  if (
    isTs &&
    !runtimeArgs.some((a) => a.includes('strip-types') || a.includes('tsx') || a.includes('ts-node')) &&
    supportsNodeStripTypes()
  ) {
    tsArgs.push('--experimental-strip-types');
  }

  return {
    command: process.execPath || 'node',
    spawnArgs: [...inspectFlag, ...tsArgs, ...runtimeArgs, ...(program ? [program] : []), ...userArgs],
    cwd,
    useNodeOptionsInspect: false,
  };
}

class MonoNodeDebugSession {
  constructor() {
    this.dap = new DapStdioServer((msg) => void this.handleDapRequest(msg));
    this.cdp = null;
    this.child = null;
    this.isLaunch = true;
    this.stopOnEntry = false;
    this.noDebug = false;
    this.configured = false;
    this.initialBreakpointsApplied = false;
    this.pendingInitialResume = false;
    this.firstBreakSeen = false;
    this.scripts = new Map();
    this.sourceRefToScriptId = new Map();
    this.nextSourceRef = 1000;
    this.breakpointsByFile = new Map();
    this.pendingBreakpoints = new Map();
    this.exceptionState = 'none';
    this.callFrames = new Map();
    this.nextFrameId = 1;
    this.varRefs = new Map();
    this.nextVarRef = 1;
    this.lastException = null;
  }

  start() {
    this.dap.start();
  }

  allocVarRef(entry) {
    const id = this.nextVarRef++;
    this.varRefs.set(id, entry);
    return id;
  }

  clearPausedState() {
    this.callFrames.clear();
    this.varRefs.clear();
    this.nextFrameId = 1;
    this.nextVarRef = 1;
    this.lastException = null;
  }

  async handleDapRequest(msg) {
    if (!msg || msg.type !== 'request') return;
    const args = msg.arguments || {};
    try {
      switch (msg.command) {
        case 'initialize':
          this.dap.respond(msg, {
            supportsConfigurationDoneRequest: true,
            supportsEvaluateForHovers: true,
            supportsSetVariable: true,
            supportsTerminateRequest: true,
            supportsRestartFrame: false,
            supportsExceptionInfoRequest: true,
            supportsLogPoints: true,
            supportsConditionalBreakpoints: true,
            exceptionBreakpointFilters: [
              { filter: 'all', label: 'All Exceptions', default: false },
              { filter: 'uncaught', label: 'Uncaught Exceptions', default: false },
            ],
          });
          this.dap.event('initialized');
          break;
        case 'launch':
          await this.handleLaunch(msg, args);
          break;
        case 'attach':
          await this.handleAttach(msg, args);
          break;
        case 'setBreakpoints':
          await this.handleSetBreakpoints(msg, args);
          break;
        case 'setExceptionBreakpoints':
          await this.handleSetExceptionBreakpoints(msg, args);
          break;
        case 'setFunctionBreakpoints':
          this.dap.respond(msg, { breakpoints: [] });
          break;
        case 'configurationDone':
          this.configured = true;
          this.dap.respond(msg, {});
          if (this.cdp && !this.noDebug) {
            await this.cdp.send('Runtime.runIfWaitingForDebugger').catch(() => {});
            await this.flushPendingInitialResume();
          }
          break;
        case 'threads':
          this.dap.respond(msg, { threads: [{ id: 1, name: 'Node.js Main' }] });
          break;
        case 'stackTrace':
          this.handleStackTrace(msg, args);
          break;
        case 'scopes':
          this.handleScopes(msg, args);
          break;
        case 'variables':
          await this.handleVariables(msg, args);
          break;
        case 'setVariable':
          await this.handleSetVariable(msg, args);
          break;
        case 'evaluate':
          await this.handleEvaluate(msg, args);
          break;
        case 'exceptionInfo':
          this.dap.respond(msg, {
            exceptionId: this.lastException?.className || 'Error',
            description: this.lastException?.description || 'Exception thrown',
            breakMode: 'always',
          });
          break;
        case 'source':
          await this.handleSource(msg, args);
          break;
        case 'continue':
          this.clearPausedState();
          await this.cdp?.send('Debugger.resume');
          this.dap.respond(msg, { allThreadsContinued: true });
          break;
        case 'next':
          this.clearPausedState();
          await this.cdp?.send('Debugger.stepOver');
          this.dap.respond(msg, {});
          break;
        case 'stepIn':
          this.clearPausedState();
          await this.cdp?.send('Debugger.stepInto');
          this.dap.respond(msg, {});
          break;
        case 'stepOut':
          this.clearPausedState();
          await this.cdp?.send('Debugger.stepOut');
          this.dap.respond(msg, {});
          break;
        case 'pause':
          await this.cdp?.send('Debugger.pause');
          this.dap.respond(msg, {});
          break;
        case 'terminate':
        case 'disconnect':
          this.cleanup(args.terminateDebuggee !== false && this.isLaunch);
          this.dap.respond(msg, {});
          setTimeout(() => process.exit(0), 20);
          break;
        default:
          this.dap.respond(msg, {});
          break;
      }
    } catch (err) {
      this.dap.respond(msg, undefined, false, err instanceof Error ? err.message : String(err));
    }
  }

  async handleLaunch(req, args) {
    this.isLaunch = true;
    this.stopOnEntry = Boolean(args.stopOnEntry);
    this.noDebug = Boolean(args.noDebug);

    const launch = buildLaunchCommand(args);
    const env = { ...process.env, ...(args.env || {}) };
    if (launch.useNodeOptionsInspect && !this.noDebug) {
      const existing = env.NODE_OPTIONS ? `${env.NODE_OPTIONS} ` : '';
      env.NODE_OPTIONS = `${existing}--inspect-brk=127.0.0.1:0`;
    }

    const child = spawn(launch.command, launch.spawnArgs, {
      cwd: launch.cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.child = child;

    child.stdout.on('data', (d) => {
      this.dap.event('output', { category: 'stdout', output: d.toString('utf8') });
    });

    child.on('exit', (code) => {
      this.dap.event('exited', { exitCode: code ?? 0 });
      this.dap.event('terminated');
    });

    if (this.noDebug) {
      child.stderr.on('data', (d) => {
        this.dap.event('output', { category: 'stderr', output: d.toString('utf8') });
      });
      this.dap.respond(req, {});
      return;
    }

    const wsUrl = await new Promise((resolve, reject) => {
      let stderrAcc = '';
      let settled = false;

      const finishResolve = (url) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        child.off('error', onLaunchError);
        child.off('exit', onLaunchExit);
        resolve(url);
      };

      const finishReject = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        child.off('error', onLaunchError);
        child.off('exit', onLaunchExit);
        reject(err);
      };

      const timer = setTimeout(() => {
        finishReject(new Error(`Timed out waiting for Node.js inspector URL. stderr:\n${stderrAcc}`));
      }, 10000);

      const onLaunchError = (err) => finishReject(err);
      const onLaunchExit = (code) =>
        finishReject(new Error(`Node process exited early (code=${code}). stderr:\n${stderrAcc}`));

      child.stderr.on('data', (chunk) => {
        const text = chunk.toString('utf8');
        stderrAcc += text;
        if (text.includes('Waiting for the debugger to disconnect')) {
          this.cdp?.close();
          return;
        }
        const m = /ws:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+\/[^\s\r\n]+/.exec(text);
        if (m) {
          finishResolve(m[0]);
        } else if (
          !text.includes('For help, see: https://nodejs.org/en/docs/inspector') &&
          !text.includes('Debugger attached.')
        ) {
          this.dap.event('output', { category: 'stderr', output: text });
        }
      });

      child.once('error', onLaunchError);
      child.once('exit', onLaunchExit);
    });

    await this.attachCdp(wsUrl);
    this.dap.respond(req, {});
  }

  async handleAttach(req, args) {
    this.isLaunch = false;
    this.stopOnEntry = false;
    const host = assertLoopbackHost(args.address || args.host || '127.0.0.1');
    const port = Number(args.port || 9229);
    const wsUrl = await fetchInspectorUrl(host, port);
    await this.attachCdp(wsUrl);
    this.dap.respond(req, {});
  }

  hasSourceBreakpointAt(filePath, line1Based) {
    if (!filePath || !line1Based) return false;
    const key = canonicalFileKey(filePath);
    const entry = this.breakpointsByFile.get(key);
    if (!entry) return false;
    return entry.specs.some((b) => (b.line || 1) === line1Based && !b.logMessage);
  }

  async flushPendingInitialResume() {
    if (!this.pendingInitialResume || !this.cdp) return;
    if (!this.initialBreakpointsApplied || !this.configured) return;
    this.pendingInitialResume = false;
    await this.cdp.send('Debugger.resume').catch(() => {});
  }

  async attachCdp(wsUrl) {
    const cdp = new LoopbackCdpClient();
    this.cdp = cdp;
    this.initialBreakpointsApplied = false;
    this.pendingInitialResume = false;
    await cdp.connect(wsUrl);

    cdp.on('Debugger.scriptParsed', (params) => {
      const url = params.url || '';
      const fsPath = url.startsWith('file://')
        ? normalizeFsPath(url)
        : path.isAbsolute(url)
          ? normalizeFsPath(url)
          : '';
      const sourceRef = fsPath ? 0 : this.nextSourceRef++;
      this.scripts.set(params.scriptId, { url, path: fsPath, sourceRef });
      if (sourceRef) this.sourceRefToScriptId.set(sourceRef, params.scriptId);
    });

    cdp.on('Debugger.resumed', () => {
      this.clearPausedState();
      this.dap.event('continued', { threadId: 1, allThreadsContinued: true });
    });

    cdp.on('Debugger.paused', (params) => {
      const frames = Array.isArray(params.callFrames) ? params.callFrames : [];
      const topCf = frames[0];
      const topScript = topCf?.location?.scriptId ? this.scripts.get(topCf.location.scriptId) : null;
      const topPath = topScript?.path || (topCf?.url ? normalizeFsPath(topCf.url) : '');
      const topLine = (topCf?.location?.lineNumber ?? 0) + 1;
      const hitsExplicitBp =
        (Array.isArray(params.hitBreakpoints) && params.hitBreakpoints.length > 0) ||
        this.hasSourceBreakpointAt(topPath, topLine);

      if (
        !this.firstBreakSeen &&
        this.isLaunch &&
        !this.stopOnEntry &&
        (params.reason === 'Break on start' || params.reason === 'other') &&
        !hitsExplicitBp
      ) {
        this.firstBreakSeen = true;
        if (this.initialBreakpointsApplied && this.configured) {
          void cdp.send('Debugger.resume').catch(() => {});
        } else {
          this.pendingInitialResume = true;
        }
        return;
      }
      this.firstBreakSeen = true;

      this.clearPausedState();
      for (const cf of frames) {
        this.callFrames.set(this.nextFrameId++, cf);
      }

      let reason = 'step';
      if (params.reason === 'exception' || params.reason === 'promiseRejection') {
        reason = 'exception';
        this.lastException = params.data || null;
      } else if (hitsExplicitBp) {
        reason = 'breakpoint';
      } else if (params.reason === 'Break on start') {
        reason = 'entry';
      }

      this.dap.event('stopped', { reason, threadId: 1, allThreadsStopped: true });
    });

    await cdp.send('Runtime.enable');
    await cdp.send('Debugger.enable');
    await cdp.send('Debugger.setPauseOnExceptions', { state: this.exceptionState });

    for (const [filePath, bps] of this.pendingBreakpoints.entries()) {
      const results = await this.applyBreakpointsForFile(filePath, bps);
      for (const bp of results) {
        this.dap.event('breakpoint', { reason: 'changed', breakpoint: bp });
      }
    }
    this.pendingBreakpoints.clear();
    this.initialBreakpointsApplied = true;

    if (this.configured) {
      await cdp.send('Runtime.runIfWaitingForDebugger').catch(() => {});
      await this.flushPendingInitialResume();
    }
  }

  async applyBreakpointsForFile(filePath, bps) {
    const norm = normalizeFsPath(filePath);
    const key = canonicalFileKey(filePath);
    const prev = this.breakpointsByFile.get(key);
    if (prev && this.cdp) {
      for (const id of prev.cdpIds) {
        await this.cdp.send('Debugger.removeBreakpoint', { breakpointId: id }).catch(() => {});
      }
    }

    const cdpIds = [];
    const results = [];
    const variants = getPathVariants(norm);
    const urlRegex = `^(${variants.map(escapeRegExp).join('|')})$`;

    for (let i = 0; i < bps.length; i++) {
      const bp = bps[i];
      let condition = bp.condition || undefined;
      if (bp.logMessage) {
        const msgExpr = JSON.stringify(bp.logMessage).replace(/\{([^}]+)\}/g, '"+($1)+"');
        condition = `(console.log(${msgExpr}), false)`;
      }
      try {
        const res = await this.cdp.send('Debugger.setBreakpointByUrl', {
          lineNumber: Math.max(0, (bp.line || 1) - 1),
          columnNumber: bp.column ? Math.max(0, bp.column - 1) : 0,
          urlRegex,
          ...(condition ? { condition } : {}),
        });
        cdpIds.push(res.breakpointId);
        const loc = Array.isArray(res.locations) && res.locations[0] ? res.locations[0] : null;
        results.push({
          id: i + 1,
          verified: true,
          line: loc ? loc.lineNumber + 1 : bp.line,
          column: loc ? loc.columnNumber + 1 : bp.column,
        });
      } catch (err) {
        results.push({
          id: i + 1,
          verified: false,
          line: bp.line,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }

    this.breakpointsByFile.set(key, { cdpIds, specs: bps });
    return results;
  }

  async handleSetBreakpoints(req, args) {
    const filePath = args.source?.path || '';
    const bps = Array.isArray(args.breakpoints) ? args.breakpoints : [];
    if (!filePath) {
      this.dap.respond(req, { breakpoints: [] });
      return;
    }
    const norm = normalizeFsPath(filePath);
    const key = canonicalFileKey(filePath);
    if (!this.cdp) {
      this.pendingBreakpoints.set(key, bps);
      this.dap.respond(req, {
        breakpoints: bps.map((b, idx) => ({ id: idx + 1, verified: true, line: b.line })),
      });
      return;
    }
    const results = await this.applyBreakpointsForFile(norm, bps);
    this.dap.respond(req, { breakpoints: results });
  }

  async handleSetExceptionBreakpoints(req, args) {
    const filters = Array.isArray(args.filters) ? args.filters : [];
    this.exceptionState = filters.includes('all')
      ? 'all'
      : filters.includes('uncaught')
        ? 'uncaught'
        : 'none';
    if (this.cdp) {
      await this.cdp.send('Debugger.setPauseOnExceptions', { state: this.exceptionState }).catch(() => {});
    }
    this.dap.respond(req, {});
  }

  handleStackTrace(req, args) {
    const start = Number(args.startFrame || 0);
    const levels = Number(args.levels || 20);
    const all = Array.from(this.callFrames.entries()).map(([id, cf]) => {
      const script = this.scripts.get(cf.location.scriptId);
      const fallbackPath =
        cf.url && (cf.url.startsWith('file://') || path.isAbsolute(cf.url))
          ? normalizeFsPath(cf.url)
          : '';
      const filePath = script?.path || fallbackPath;
      const name = filePath ? path.basename(filePath) : script?.url || cf.url || `script_${cf.location.scriptId}`;
      return {
        id,
        name: cf.functionName || '(anonymous)',
        source: filePath ? { name, path: filePath } : { name, sourceReference: script?.sourceRef || 0 },
        line: (cf.location.lineNumber ?? 0) + 1,
        column: (cf.location.columnNumber ?? 0) + 1,
      };
    });
    this.dap.respond(req, { stackFrames: all.slice(start, start + levels), totalFrames: all.length });
  }

  handleScopes(req, args) {
    const cf = this.callFrames.get(args.frameId);
    if (!cf) {
      this.dap.respond(req, { scopes: [] });
      return;
    }
    const scopes = [];
    (cf.scopeChain || []).forEach((s, rawIdx) => {
      if (!s.object?.objectId) return;
      const isGlobal = s.type === 'global';
      const label =
        s.type === 'local'
          ? 'Local'
          : s.name ||
            (s.type === 'closure'
              ? 'Closure'
              : s.type === 'module'
                ? 'Module'
                : s.type === 'block'
                  ? 'Block'
                  : isGlobal
                    ? 'Global'
                    : s.type);
      const ref = this.allocVarRef({
        kind: 'scope',
        objectId: s.object.objectId,
        callFrameId: cf.callFrameId,
        scopeNumber: rawIdx,
      });
      scopes.push({ name: label, variablesReference: ref, expensive: isGlobal });
    });
    this.dap.respond(req, { scopes });
  }

  async handleVariables(req, args) {
    const entry = this.varRefs.get(args.variablesReference);
    if (!entry || !this.cdp) {
      this.dap.respond(req, { variables: [] });
      return;
    }
    const res = await this.cdp.send('Runtime.getProperties', {
      objectId: entry.objectId,
      ownProperties: true,
      generatePreview: true,
    });
    const vars = (res.result || [])
      .filter((p) => p.name !== '__proto__' && p.value)
      .slice(0, 200)
      .map((p) => {
        const fmt = formatRemoteObject(p.value);
        const childRef = fmt.expandable
          ? this.allocVarRef({ kind: 'object', objectId: p.value.objectId })
          : 0;
        return { name: p.name, value: fmt.value, type: fmt.type, variablesReference: childRef };
      });
    this.dap.respond(req, { variables: vars });
  }

  async handleSetVariable(req, args) {
    const entry = this.varRefs.get(args.variablesReference);
    if (!entry || !this.cdp) throw new Error('Variable container not found.');

    if (
      entry.kind === 'scope' &&
      entry.callFrameId !== undefined &&
      /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(String(args.name || ''))
    ) {
      const assignRes = await this.cdp.send('Debugger.evaluateOnCallFrame', {
        callFrameId: entry.callFrameId,
        expression: `${args.name} = (${args.value})`,
      });
      if (assignRes.exceptionDetails) {
        throw new Error(
          assignRes.exceptionDetails.exception?.description ||
            assignRes.exceptionDetails.text ||
            'Failed to set variable',
        );
      }
      const fmt = formatRemoteObject(assignRes.result);
      this.dap.respond(req, {
        value: fmt.value,
        type: fmt.type,
        variablesReference: fmt.expandable
          ? this.allocVarRef({ kind: 'object', objectId: assignRes.result.objectId })
          : 0,
      });
      return;
    }

    const evalRes = await this.cdp.send('Runtime.evaluate', {
      expression: `(${args.value})`,
      returnByValue: false,
    });
    if (evalRes.exceptionDetails) {
      throw new Error(evalRes.exceptionDetails.text || 'Invalid expression');
    }
    const callArg = evalRes.result.objectId
      ? { objectId: evalRes.result.objectId }
      : { value: evalRes.result.value };

    await this.cdp.send('Runtime.callFunctionOn', {
      objectId: entry.objectId,
      functionDeclaration: 'function(k, v) { this[k] = v; }',
      arguments: [{ value: args.name }, callArg],
    });

    const fmt = formatRemoteObject(evalRes.result);
    this.dap.respond(req, {
      value: fmt.value,
      type: fmt.type,
      variablesReference: fmt.expandable
        ? this.allocVarRef({ kind: 'object', objectId: evalRes.result.objectId })
        : 0,
    });
  }

  async handleEvaluate(req, args) {
    if (!this.cdp) throw new Error('Debugger is not connected.');
    const cf = args.frameId
      ? this.callFrames.get(args.frameId)
      : Array.from(this.callFrames.values())[0];
    const res = cf
      ? await this.cdp.send('Debugger.evaluateOnCallFrame', {
          callFrameId: cf.callFrameId,
          expression: String(args.expression || ''),
          includeCommandLineAPI: true,
          generatePreview: true,
        })
      : await this.cdp.send('Runtime.evaluate', {
          expression: String(args.expression || ''),
          includeCommandLineAPI: true,
          generatePreview: true,
        });

    if (res.exceptionDetails) {
      throw new Error(
        res.exceptionDetails.exception?.description ||
          res.exceptionDetails.text ||
          'Evaluation failed',
      );
    }
    const fmt = formatRemoteObject(res.result);
    this.dap.respond(req, {
      result: fmt.value,
      type: fmt.type,
      variablesReference: fmt.expandable
        ? this.allocVarRef({ kind: 'object', objectId: res.result.objectId })
        : 0,
    });
  }

  async handleSource(req, args) {
    const ref = args.sourceReference || args.source?.sourceReference;
    const scriptId = this.sourceRefToScriptId.get(ref);
    if (!scriptId || !this.cdp) {
      this.dap.respond(req, { content: '' });
      return;
    }
    const res = await this.cdp.send('Debugger.getScriptSource', { scriptId });
    this.dap.respond(req, { content: res.scriptSource || '', mimeType: 'text/javascript' });
  }

  cleanup(killChild) {
    try {
      this.cdp?.close();
    } catch {
      /* ignore */
    }
    if (killChild && this.child && !this.child.killed) {
      try {
        this.child.kill('SIGTERM');
      } catch {
        /* ignore */
      }
    }
  }
}

if (
  fs.existsSync(process.argv[1] || '') &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const session = new MonoNodeDebugSession();
  session.start();
}
