// tests/nodeDebugAdapter.test.mjs
// End-to-end stdio DAP test of adapters/mono-node-debug.mjs + ts-mscode parity helpers.

import { describe, expect, mock, test } from 'bun:test';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveTsOptions, DEFAULT_MAX_TSSERVER_MEMORY } from '../serverConfig.js';

mock.module('@mscode/api', () => ({
  window: {},
  workspace: {},
  commands: {},
  fs: {},
  termis: {},
  debug: {},
  lsp: {},
  terminalSwitch: {},
}));

const { organizeImportsText } = await import('../tsCommands.js');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const adapterPath = path.resolve(__dirname, '../adapters/mono-node-debug.mjs');

class TestDapHarness {
  constructor(proc) {
    this.proc = proc;
    this.buf = Buffer.alloc(0);
    this.seq = 1;
    this.pending = new Map();
    this.events = [];
    this.unconsumedEvents = [];
    this.eventWaiters = [];

    proc.stdout.on('data', (chunk) => {
      this.buf = Buffer.concat([this.buf, chunk]);
      this.drain();
    });
  }

  drain() {
    while (true) {
      const sep = this.buf.indexOf('\r\n\r\n');
      if (sep === -1) return;
      const head = this.buf.subarray(0, sep).toString('ascii');
      const m = /Content-Length:\s*(\d+)/i.exec(head);
      if (!m) {
        this.buf = this.buf.subarray(sep + 4);
        continue;
      }
      const len = Number.parseInt(m[1], 10);
      const start = sep + 4;
      if (this.buf.length < start + len) return;
      const msg = JSON.parse(this.buf.subarray(start, start + len).toString('utf8'));
      this.buf = this.buf.subarray(start + len);
      this.onMessage(msg);
    }
  }

  onMessage(msg) {
    if (msg.type === 'response') {
      const p = this.pending.get(msg.request_seq);
      if (p) {
        this.pending.delete(msg.request_seq);
        if (msg.success) p.resolve(msg.body || {});
        else p.reject(new Error(msg.message || `DAP ${msg.command} failed`));
      }
      return;
    }
    if (msg.type === 'event') {
      this.events.push(msg);
      for (let i = 0; i < this.eventWaiters.length; i++) {
        const w = this.eventWaiters[i];
        if (w.predicate(msg)) {
          this.eventWaiters.splice(i, 1);
          clearTimeout(w.timer);
          w.resolve(msg);
          return;
        }
      }
      if (!this.unconsumedEvents) this.unconsumedEvents = [];
      this.unconsumedEvents.push(msg);
    }
  }

  request(command, args = {}) {
    const seq = this.seq++;
    const payload = Buffer.from(
      JSON.stringify({ seq, type: 'request', command, arguments: args }),
      'utf8',
    );
    const frame = Buffer.concat([
      Buffer.from(`Content-Length: ${payload.length}\r\n\r\n`, 'ascii'),
      payload,
    ]);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(seq);
        reject(new Error(`DAP request ${command} timed out`));
      }, 8000);
      this.pending.set(seq, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.proc.stdin.write(frame);
    });
  }

  waitForEvent(eventName, timeoutMs = 8000) {
    const existingIdx = this.unconsumedEvents.findIndex((e) => e.event === eventName);
    if (existingIdx !== -1) {
      return Promise.resolve(this.unconsumedEvents.splice(existingIdx, 1)[0]);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`Timed out waiting for DAP event "${eventName}"`)),
        timeoutMs,
      );
      this.eventWaiters.push({
        predicate: (m) => m.event === eventName,
        resolve,
        timer,
      });
    });
  }
}

describe('ts-mscode Node DAP Adapter & VS Code Parity', () => {
  test('debugs a real Node.js script over stdio DAP (breakpoint -> inspect -> setVariable -> eval -> continue)', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mono-dap-node-'));
    const scriptPath = path.join(tmpDir, 'sample.mjs');
    fs.writeFileSync(
      scriptPath,
      [
        'function compute(x) {',
        '  let total = x + 10;',
        '  const factor = 2;', // line 3: breakpoint here (before total is read on line 4)
        '  total = total * factor;',
        '  return total;',
        '}',
        'const answer = compute(5);',
        'console.log("RESULT=" + answer);',
      ].join('\n'),
      'utf8',
    );

    const proc = spawn('node', [adapterPath], { stdio: ['pipe', 'pipe', 'pipe'] });
    const dap = new TestDapHarness(proc);

    try {
      const caps = await dap.request('initialize', { adapterID: 'node', linesStartAt1: true });
      expect(caps.supportsConfigurationDoneRequest).toBe(true);
      expect(caps.supportsSetVariable).toBe(true);
      await dap.waitForEvent('initialized');

      // Launch target script (starts paused at inspector entry until configurationDone)
      await dap.request('launch', {
        program: scriptPath,
        cwd: tmpDir,
        stopOnEntry: false,
      });

      const bpRes = await dap.request('setBreakpoints', {
        source: { path: scriptPath },
        breakpoints: [{ line: 3 }],
      });
      expect(bpRes.breakpoints[0]?.verified).toBe(true);

      const stoppedPromise = dap.waitForEvent('stopped');
      await dap.request('configurationDone');
      const stopped = await stoppedPromise;
      expect(stopped.body.reason).toBe('breakpoint');

      const threads = await dap.request('threads');
      expect(threads.threads[0]?.id).toBe(1);

      const stack = await dap.request('stackTrace', { threadId: 1 });
      const topFrame = stack.stackFrames[0];
      expect(topFrame.name).toBe('compute');
      expect(topFrame.line).toBe(3);

      const scopes = await dap.request('scopes', { frameId: topFrame.id });
      const localScope = scopes.scopes.find((s) => s.name === 'Local') || scopes.scopes[0];
      expect(localScope).toBeDefined();

      const vars = await dap.request('variables', {
        variablesReference: localScope.variablesReference,
      });
      const totalVar = vars.variables.find((v) => v.name === 'total');
      expect(totalVar?.value).toBe('15');

      // Mutate local variable `total` from 15 to 50 -> result becomes 100
      const setRes = await dap.request('setVariable', {
        variablesReference: localScope.variablesReference,
        name: 'total',
        value: '50',
      });
      expect(setRes.value).toBe('50');

      const evalRes = await dap.request('evaluate', {
        expression: 'total + x',
        frameId: topFrame.id,
        context: 'repl',
      });
      expect(evalRes.result).toBe('55');

      const termPromise = dap.waitForEvent('terminated');
      await dap.request('continue', { threadId: 1 });
      await termPromise;

      const allOutput = dap.events
        .filter((e) => e.event === 'output')
        .map((e) => e.body?.output || '')
        .join('');
      expect(allOutput).toContain('RESULT=100');

      await dap.request('disconnect', { terminateDebuggee: true });
    } finally {
      proc.kill('SIGTERM');
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('rejects non-loopback attach host in mono-node-debug.mjs', async () => {
    const proc = spawn('node', [adapterPath], { stdio: ['pipe', 'pipe', 'pipe'] });
    const dap = new TestDapHarness(proc);
    try {
      await dap.request('initialize', { adapterID: 'node' });
      await expect(
        dap.request('attach', { address: '0.0.0.0', port: 9229 }),
      ).rejects.toThrow(/non-loopback/i);
    } finally {
      proc.kill('SIGTERM');
    }
  });

  test('resolveTsOptions uses mobile-safe 1024MB default and wires implicitProjectConfig + JS format', () => {
    expect(DEFAULT_MAX_TSSERVER_MEMORY).toBe(1024);
    const opts = resolveTsOptions({
      'typescript.implicitProjectConfig.checkJs': true,
      'javascript.format.semicolons': 'remove',
      'typescript.referencesCodeLens.enabled': true,
    });
    expect(opts.initializationOptions.tsserver.maxTsServerMemory).toBe(1024);
    expect(opts.implicitProjectConfiguration.checkJs).toBe(true);
    expect(opts.javascript.formatOptions.semicolons).toBe('remove');
    expect(opts.codeLens).toBe(true);
  });

  test('hits line-1 & symlinked breakpoints when setBreakpoints + configurationDone race ahead of launch', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mono-dap-race-'));
    const realDir = path.join(tmpDir, 'real');
    const linkDir = path.join(tmpDir, 'link');
    fs.mkdirSync(realDir);
    fs.symlinkSync(realDir, linkDir, 'dir');

    const realScript = path.join(realDir, 'fast.mjs');
    const symlinkScript = path.join(linkDir, 'fast.mjs');
    fs.writeFileSync(
      realScript,
      [
        'const alpha = 42;', // line 1: must NOT be skipped by --inspect-brk auto-resume
        'const beta = alpha * 2;',
        'console.log("BETA=" + beta);',
      ].join('\n'),
      'utf8',
    );

    const proc = spawn('node', [adapterPath], { stdio: ['pipe', 'pipe', 'pipe'] });
    const dap = new TestDapHarness(proc);

    try {
      await dap.request('initialize', { adapterID: 'node', linesStartAt1: true });
      await dap.waitForEvent('initialized');

      // Mirror DebugSession.initializeAndStart(): fire launch WITHOUT awaiting it before
      // sending setBreakpoints (using the symlink path!) and configurationDone.
      const launchPromise = dap.request('launch', {
        program: realScript,
        cwd: realDir,
        stopOnEntry: false,
      });
      const bpPromise = dap.request('setBreakpoints', {
        source: { path: symlinkScript },
        breakpoints: [{ line: 1 }],
      });
      const configPromise = dap.request('configurationDone');
      const stoppedPromise = dap.waitForEvent('stopped');

      await Promise.all([launchPromise, bpPromise, configPromise]);
      const stopped = await stoppedPromise;
      expect(stopped.body.reason).toBe('breakpoint');

      const stack = await dap.request('stackTrace', { threadId: 1 });
      const topFrame = stack.stackFrames[0];
      expect(topFrame?.line).toBe(1);

      // Step over line 1 so `alpha` is initialized before checking variables
      const stepStopped = dap.waitForEvent('stopped');
      await dap.request('next', { threadId: 1 });
      await stepStopped;

      const stack2 = await dap.request('stackTrace', { threadId: 1 });
      const frame2 = stack2.stackFrames[0];
      expect(frame2?.line).toBe(2);

      const scopes = await dap.request('scopes', { frameId: frame2.id });
      const localScope = scopes.scopes.find((s) => s.name === 'Local') || scopes.scopes[0];
      expect(localScope).toBeDefined();

      const vars = await dap.request('variables', {
        variablesReference: localScope.variablesReference,
      });
      const alphaVar = vars.variables.find((v) => v.name === 'alpha');
      expect(alphaVar?.value).toBe('42');

      const termPromise = dap.waitForEvent('terminated');
      await dap.request('continue', { threadId: 1 });
      await termPromise;
      await dap.request('disconnect', { terminateDebuggee: true });
    } finally {
      proc.kill('SIGTERM');
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('organizeImportsText sorts and deduplicates JS/TS import groups cleanly', () => {
    const input = [
      "import { z } from './zeta.js';",
      "import { a } from './alpha.js';",
      "import React from 'react';",
      "import fs from 'node:fs';",
      "import { a } from './alpha.js';",
      '',
      'export const ok = true;',
    ].join('\n');
    const organized = organizeImportsText(input);
    expect(organized).toBe(
      [
        "import fs from 'node:fs';",
        "import React from 'react';",
        "import { a } from './alpha.js';",
        "import { z } from './zeta.js';",
        '',
        'export const ok = true;',
      ].join('\n'),
    );
  });
});
