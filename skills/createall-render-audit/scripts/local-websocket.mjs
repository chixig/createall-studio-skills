// Minimal text-only transport for the renderer's loopback Chrome CDP connection.
// Node 20 may have fetch without a global WebSocket. Never use this for remote URLs.
import { createHash, randomBytes } from 'node:crypto';
import { request } from 'node:http';

const LIMIT = 256 * 1024 * 1024;

export class LocalWebSocket extends EventTarget {
  static OPEN = 1;
  static CLOSING = 2;
  readyState = 0;
  #request;
  #socket;
  #input = Buffer.alloc(0);
  #fragments = [];
  #size = 0;

  constructor(address) {
    super();
    const url = new URL(address);
    if (url.protocol !== 'ws:' || url.hostname !== '127.0.0.1' || !url.port ||
        !/^\/devtools\/browser\/[\w-]+$/.test(url.pathname) || url.username || url.password || url.search || url.hash) {
      throw new Error('仅允许本机 Chrome 调试端口');
    }
    const key = randomBytes(16).toString('base64');
    const accept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    this.#request = request({ host: '127.0.0.1', port: url.port, path: url.pathname, agent: false,
      headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': 13, 'Sec-WebSocket-Key': key } });
    this.#request.once('error', () => this.#fail());
    this.#request.once('response', res => { res.destroy(); this.#fail(); });
    this.#request.once('upgrade', (res, socket, head) => {
      if (this.readyState !== 0 || res.statusCode !== 101 || res.headers['sec-websocket-accept'] !== accept) {
        socket.destroy(); this.#fail(); return;
      }
      this.#socket = socket;
      socket.on('error', () => this.#fail());
      socket.on('close', () => this.close());
      socket.on('data', data => this.#read(data));
      this.readyState = LocalWebSocket.OPEN;
      this.dispatchEvent(new Event('open'));
      if (head.length) this.#read(head);
    });
    this.#request.end();
  }

  #fail() {
    if (this.readyState >= LocalWebSocket.CLOSING) return;
    this.dispatchEvent(new Event('error'));
    this.close();
  }

  #read(chunk) {
    this.#input = this.#input.length ? Buffer.concat([this.#input, chunk]) : chunk;
    while (this.readyState === LocalWebSocket.OPEN && this.#input.length >= 2) {
      const b = this.#input, fin = Boolean(b[0] & 128), opcode = b[0] & 15;
      if ((b[0] & 112) || (b[1] & 128)) return this.#fail();
      const code = b[1], offset = code < 126 ? 2 : code === 126 ? 4 : 10;
      if (b.length < offset) return;
      const length = code < 126 ? code : code === 126 ? b.readUInt16BE(2) : Number(b.readBigUInt64BE(2));
      if (length > LIMIT - this.#size || (opcode >= 8 && (!fin || length > 125))) return this.#fail();
      if (b.length < offset + length) return;
      const payload = b.subarray(offset, offset + length);
      this.#input = b.subarray(offset + length);
      if (opcode === 8) return this.close();
      if (opcode === 9) { this.#write(10, payload); continue; }
      if (opcode === 10) continue;
      if (opcode !== (this.#fragments.length ? 0 : 1)) return this.#fail();
      this.#fragments.push(payload);
      this.#size += length;
      if (fin) {
        const data = Buffer.concat(this.#fragments, this.#size).toString('utf8');
        this.#fragments = [];
        this.#size = 0;
        this.dispatchEvent(Object.assign(new Event('message'), { data }));
      }
    }
  }

  #write(opcode, data) {
    if (this.readyState !== LocalWebSocket.OPEN) throw new Error('Chrome 连接已关闭');
    const n = data.length, offset = n < 126 ? 2 : n <= 65535 ? 4 : 10;
    const frame = Buffer.allocUnsafe(offset + 4 + n);
    frame[0] = 128 | opcode;
    frame[1] = 128 | (offset === 2 ? n : offset === 4 ? 126 : 127);
    if (offset === 4) frame.writeUInt16BE(n, 2);
    if (offset === 10) frame.writeBigUInt64BE(BigInt(n), 2);
    const mask = randomBytes(4);
    mask.copy(frame, offset);
    for (let i = 0; i < n; i++) frame[offset + 4 + i] = data[i] ^ mask[i % 4];
    this.#socket.write(frame);
  }

  send(text) { this.#write(1, Buffer.from(text)); }
  close() {
    if (this.readyState >= LocalWebSocket.CLOSING) return;
    this.readyState = 3;
    this.#socket?.destroy();
    this.#request.destroy();
    this.dispatchEvent(new Event('close'));
  }
}
