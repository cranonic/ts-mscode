// adapters/loopback-cdp.mjs
// Zero-dependency RFC 6455 loopback-only WebSocket CDP client + Content-Length DAP stdio server.

import crypto from 'node:crypto';
import http from 'node:http';
import net from 'node:net';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);

export function assertLoopbackHost(host) {
  const normalized = String(host || '127.0.0.1').trim().toLowerCase();
  if (!LOOPBACK_HOSTS.has(normalized)) {
    throw new Error(
      `Security policy rejected non-loopback debug target host "${host}". Only 127.0.0.1 / localhost is allowed.`,
    );
  }
  return '127.0.0.1';
}

export function fetchInspectorUrl(host, port) {
  const safeHost = assertLoopbackHost(host);
  return new Promise((resolve, reject) => {
    const req = http.get({ host: safeHost, port, path: '/json/list', timeout: 5000 }, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => {
        try {
          const list = JSON.parse(body);
          const target = Array.isArray(list) ? list.find((t) => t.webSocketDebuggerUrl) : null;
          if (!target?.webSocketDebuggerUrl) {
            reject(new Error(`No active Node.js inspector target found on ${safeHost}:${port}.`));
            return;
          }
          resolve(target.webSocketDebuggerUrl);
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error(`Timed out connecting to Node.js inspector at ${safeHost}:${port}.`));
    });
  });
}

export class DapStdioServer {
  constructor(onMessage) {
    this.onMessage = onMessage;
    this.buffer = Buffer.alloc(0);
    this.seq = 1;
  }

  start() {
    process.stdin.on('data', (chunk) => {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      this.drain();
    });
    process.stdin.on('end', () => process.exit(0));
  }

  drain() {
    while (true) {
      const sep = this.buffer.indexOf('\r\n\r\n');
      if (sep === -1) return;
      const header = this.buffer.subarray(0, sep).toString('ascii');
      const match = /Content-Length:\s*(\d+)/i.exec(header);
      if (!match) {
        this.buffer = this.buffer.subarray(sep + 4);
        continue;
      }
      const len = Number.parseInt(match[1], 10);
      const bodyStart = sep + 4;
      if (this.buffer.length < bodyStart + len) return;
      const raw = this.buffer.subarray(bodyStart, bodyStart + len).toString('utf8');
      this.buffer = this.buffer.subarray(bodyStart + len);
      try {
        this.onMessage(JSON.parse(raw));
      } catch {
        /* ignore malformed frame */
      }
    }
  }

  send(msg) {
    const payload = Buffer.from(JSON.stringify({ seq: this.seq++, ...msg }), 'utf8');
    const header = Buffer.from(`Content-Length: ${payload.length}\r\n\r\n`, 'ascii');
    process.stdout.write(Buffer.concat([header, payload]));
  }

  respond(req, body = {}, success = true, message) {
    this.send({
      type: 'response',
      request_seq: req.seq,
      command: req.command,
      success,
      ...(message ? { message } : {}),
      ...(success ? { body } : {}),
    });
  }

  event(eventName, body = {}) {
    this.send({ type: 'event', event: eventName, body });
  }
}

export class LoopbackCdpClient {
  constructor() {
    this.socket = null;
    this.buf = Buffer.alloc(0);
    this.nextId = 1;
    this.pending = new Map();
    this.eventHandlers = new Map();
    this.closed = false;
  }

  connect(wsUrl) {
    const parsed = new URL(wsUrl);
    const host = assertLoopbackHost(parsed.hostname);
    const port = Number(parsed.port);
    const resource = `${parsed.pathname}${parsed.search}`;

    return new Promise((resolve, reject) => {
      const key = crypto.randomBytes(16).toString('base64');
      const sock = net.createConnection({ host, port });
      this.socket = sock;

      let upgraded = false;
      let handshakeBuf = Buffer.alloc(0);

      sock.on('connect', () => {
        sock.write(
          `GET ${resource} HTTP/1.1\r\n` +
            `Host: ${host}:${port}\r\n` +
            `Upgrade: websocket\r\n` +
            `Connection: Upgrade\r\n` +
            `Sec-WebSocket-Key: ${key}\r\n` +
            `Sec-WebSocket-Version: 13\r\n\r\n`,
        );
      });

      sock.on('data', (chunk) => {
        if (!upgraded) {
          handshakeBuf = Buffer.concat([handshakeBuf, chunk]);
          const idx = handshakeBuf.indexOf('\r\n\r\n');
          if (idx === -1) return;
          const head = handshakeBuf.subarray(0, idx).toString('ascii');
          if (!head.startsWith('HTTP/1.1 101')) {
            reject(new Error(`CDP WebSocket handshake failed: ${head.split('\r\n')[0]}`));
            sock.destroy();
            return;
          }
          upgraded = true;
          const rest = handshakeBuf.subarray(idx + 4);
          handshakeBuf = Buffer.alloc(0);
          resolve();
          if (rest.length > 0) this.onFrameData(rest);
          return;
        }
        this.onFrameData(chunk);
      });

      sock.on('error', (err) => {
        if (!upgraded) reject(err);
        this.rejectAll(err);
      });

      sock.on('close', () => {
        this.closed = true;
        this.rejectAll(new Error('CDP connection closed.'));
      });
    });
  }

  onFrameData(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    while (this.buf.length >= 2) {
      const first = this.buf[0];
      const second = this.buf[1];
      const opcode = first & 0x0f;
      const masked = (second & 0x80) !== 0;
      let payloadLen = second & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (this.buf.length < 4) return;
        payloadLen = this.buf.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this.buf.length < 10) return;
        payloadLen = Number(this.buf.readBigUInt64BE(2));
        offset = 10;
      }

      const maskLen = masked ? 4 : 0;
      if (this.buf.length < offset + maskLen + payloadLen) return;

      const payload = Buffer.from(
        this.buf.subarray(offset + maskLen, offset + maskLen + payloadLen),
      );
      if (masked) {
        const mask = this.buf.subarray(offset, offset + 4);
        for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
      }
      this.buf = this.buf.subarray(offset + maskLen + payloadLen);

      if (opcode === 0x8) {
        this.close();
        return;
      }
      if (opcode === 0x9) {
        this.sendRawFrame(0x0a, payload);
        continue;
      }
      if (opcode === 0x1) {
        try {
          this.handleCdpMessage(JSON.parse(payload.toString('utf8')));
        } catch {
          /* ignore */
        }
      }
    }
  }

  sendRawFrame(opcode, payloadBuf) {
    if (!this.socket || this.closed) return;
    const len = payloadBuf.length;
    const mask = crypto.randomBytes(4);
    let header;
    if (len < 126) {
      header = Buffer.alloc(6);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | len;
      mask.copy(header, 2);
    } else if (len < 65536) {
      header = Buffer.alloc(8);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | 126;
      header.writeUInt16BE(len, 2);
      mask.copy(header, 4);
    } else {
      header = Buffer.alloc(14);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | 127;
      header.writeBigUInt64BE(BigInt(len), 2);
      mask.copy(header, 10);
    }
    const maskedPayload = Buffer.allocUnsafe(len);
    for (let i = 0; i < len; i++) maskedPayload[i] = payloadBuf[i] ^ mask[i % 4];
    this.socket.write(Buffer.concat([header, maskedPayload]));
  }

  send(method, params = {}) {
    if (!this.socket || this.closed) {
      return Promise.reject(new Error(`CDP not connected (${method})`));
    }
    const id = this.nextId++;
    const json = Buffer.from(JSON.stringify({ id, method, params }), 'utf8');
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.sendRawFrame(0x01, json);
    });
  }

  on(eventName, fn) {
    if (!this.eventHandlers.has(eventName)) this.eventHandlers.set(eventName, new Set());
    this.eventHandlers.get(eventName).add(fn);
  }

  handleCdpMessage(msg) {
    if (typeof msg.id === 'number') {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      else p.resolve(msg.result || {});
      return;
    }
    if (msg.method) {
      const set = this.eventHandlers.get(msg.method);
      if (set) {
        for (const fn of set) {
          try {
            fn(msg.params || {});
          } catch {
            /* isolate */
          }
        }
      }
    }
  }

  rejectAll(err) {
    for (const [, p] of this.pending) p.reject(err);
    this.pending.clear();
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    try {
      this.socket?.end();
      this.socket?.destroy();
    } catch {
      /* ignore */
    }
  }
}
