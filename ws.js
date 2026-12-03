/* ============================================================
   零依赖 WebSocket 服务端（RFC 6455 最小实现）
   只支持本游戏需要的：文本帧、分片、ping/pong、close
   ============================================================ */
'use strict';

const crypto = require('crypto');
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function acceptKey(key) {
  return crypto.createHash('sha1').update(key + GUID).digest('base64');
}

/* 生成一帧（服务端发往客户端，不加掩码） */
function encode(data, opcode) {
  const payload = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
  const len = payload.length;
  let header;

  if (len < 126) {
    header = Buffer.alloc(2);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  header[0] = 0x80 | (opcode || 0x1);
  return Buffer.concat([header, payload]);
}

const OP_TEXT = 0x1, OP_BIN = 0x2, OP_CLOSE = 0x8, OP_PING = 0x9, OP_PONG = 0xA;

/* 把一个 upgrade 后的 socket 变成 WebSocket */
function bind(socket, handlers) {
  let buf = Buffer.alloc(0);
  let fragments = [];
  let closed = false;

  const api = {
    send(text) {
      if (closed) return false;
      try { socket.write(encode(text, OP_TEXT)); return true; }
      catch (e) { api.close(); return false; }
    },
    ping() {
      if (closed) return;
      try { socket.write(encode('', OP_PING)); } catch (e) { api.close(); }
    },
    close() {
      if (closed) return;
      closed = true;
      try { socket.write(encode('', OP_CLOSE)); } catch (e) { /* ignore */ }
      try { socket.end(); } catch (e) { /* ignore */ }
      try { socket.destroy(); } catch (e) { /* ignore */ }
    },
    get isOpen() { return !closed; }
  };

  socket.setNoDelay(true);
  socket.on('data', chunk => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;

    while (true) {
      if (buf.length < 2) return;
      const b0 = buf[0], b1 = buf[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let off = 2;

      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2); off = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        len = Number(buf.readBigUInt64BE(2)); off = 10;
        if (len > 4 * 1024 * 1024) { api.close(); return; } // 防滥用
      }

      const need = off + (masked ? 4 : 0) + len;
      if (buf.length < need) return;

      let payload;
      if (masked) {
        const mask = buf.slice(off, off + 4);
        payload = Buffer.alloc(len);
        for (let i = 0; i < len; i++) payload[i] = buf[off + 4 + i] ^ mask[i & 3];
      } else {
        payload = buf.slice(off, off + len);
      }
      buf = buf.slice(need);

      if (opcode === OP_CLOSE) { api.close(); return; }
      if (opcode === OP_PING) { try { socket.write(encode(payload, OP_PONG)); } catch (e) {} continue; }
      if (opcode === OP_PONG) { if (handlers.onPong) handlers.onPong(); continue; }

      if (opcode === 0x0) { // 续帧
        fragments.push(payload);
        if (fin) {
          const full = Buffer.concat(fragments).toString('utf8');
          fragments = [];
          if (handlers.onMessage) handlers.onMessage(full);
        }
        continue;
      }

      if (opcode === OP_TEXT || opcode === OP_BIN) {
        if (!fin) { fragments = [payload]; continue; }
        if (handlers.onMessage) handlers.onMessage(payload.toString('utf8'));
      }
    }
  });

  socket.on('close', () => { if (!closed) { closed = true; if (handlers.onClose) handlers.onClose(); } });
  socket.on('error', () => { if (!closed) { closed = true; if (handlers.onClose) handlers.onClose(); } });

  return api;
}

/* 完成握手 */
function handshake(req, socket) {
  const key = req.headers['sec-websocket-key'];
  if (!key) { socket.destroy(); return false; }
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\n' +
    'Connection: Upgrade\r\n' +
    'Sec-WebSocket-Accept: ' + acceptKey(key) + '\r\n\r\n'
  );
  return true;
}

module.exports = { handshake, bind };