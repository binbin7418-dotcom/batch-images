/* Batch Images — streaming ZIP writer (store method, no compression:
 * JPEG/PNG/WebP payloads are already compressed).
 * Writes local headers + data descriptors as files arrive, so a batch of
 * 500+ images never has to sit in memory: pair it with a File System
 * Access writable stream and output goes straight to disk.
 * Shared by the browser app and the Node test suite.
 */
(function (global) {
  'use strict';

  var CRC_TABLE = (function () {
    var t = new Int32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c;
    }
    return t;
  })();

  function crc32Update(crc, bytes) {
    var c = crc ^ 0xFFFFFFFF;
    for (var i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  function crc32(bytes) { return crc32Update(0, bytes); }

  var encoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
  function utf8(str) {
    if (encoder) return encoder.encode(str);
    var u = unescape(encodeURIComponent(str));
    var a = new Uint8Array(u.length);
    for (var i = 0; i < u.length; i++) a[i] = u.charCodeAt(i);
    return a;
  }

  function dosDateTime(d) {
    var time = ((d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1)) & 0xFFFF;
    var date = (((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()) & 0xFFFF;
    return { time: time, date: date };
  }

  // writeFn: (Uint8Array) => Promise<void>
  function ZipWriter(writeFn) {
    this._write = writeFn;
    this._offset = 0;
    this._entries = [];
    this._closed = false;
  }

  ZipWriter.prototype._emit = async function (bytes) {
    await this._write(bytes);
    this._offset += bytes.length;
  };

  // blobLike: anything with .size and either .stream() or .arrayBuffer()
  ZipWriter.prototype.add = async function (name, blobLike) {
    if (this._closed) throw new Error('zip already closed');
    var nameBytes = utf8(name);
    var dt = dosDateTime(new Date());
    var localOffset = this._offset;

    var head = new DataView(new ArrayBuffer(30));
    head.setUint32(0, 0x04034b50, true);
    head.setUint16(4, 20, true);            // version needed
    head.setUint16(6, 0x0808, true);        // flags: UTF-8 + data descriptor
    head.setUint16(8, 0, true);             // method: store
    head.setUint16(10, dt.time, true);
    head.setUint16(12, dt.date, true);
    head.setUint32(14, 0, true);            // crc (in descriptor)
    head.setUint32(18, 0, true);            // compressed size
    head.setUint32(22, 0, true);            // uncompressed size
    head.setUint16(26, nameBytes.length, true);
    head.setUint16(28, 0, true);            // extra length
    await this._emit(new Uint8Array(head.buffer));
    await this._emit(nameBytes);

    var crc = 0;
    var size = 0;
    if (blobLike.stream) {
      var reader = blobLike.stream().getReader();
      for (;;) {
        var step = await reader.read();
        if (step.done) break;
        crc = crc32Update(crc, step.value);
        size += step.value.length;
        await this._emit(step.value);
      }
    } else {
      var buf = new Uint8Array(await blobLike.arrayBuffer());
      crc = crc32Update(crc, buf);
      size = buf.length;
      await this._emit(buf);
    }

    var desc = new DataView(new ArrayBuffer(16));
    desc.setUint32(0, 0x08074b50, true);
    desc.setUint32(4, crc, true);
    desc.setUint32(8, size, true);
    desc.setUint32(12, size, true);
    await this._emit(new Uint8Array(desc.buffer));

    this._entries.push({ nameBytes: nameBytes, crc: crc, size: size, offset: localOffset, time: dt.time, date: dt.date });
    return { size: size, crc: crc };
  };

  ZipWriter.prototype.addText = async function (name, text) {
    var bytes = utf8(text);
    var blobLike = {
      size: bytes.length,
      arrayBuffer: function () { return Promise.resolve(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)); }
    };
    return this.add(name, blobLike);
  };

  ZipWriter.prototype.close = async function () {
    if (this._closed) throw new Error('zip already closed');
    this._closed = true;
    var cdStart = this._offset;
    for (var i = 0; i < this._entries.length; i++) {
      var e = this._entries[i];
      var rec = new DataView(new ArrayBuffer(46));
      rec.setUint32(0, 0x02014b50, true);
      rec.setUint16(4, 20, true);           // version made by
      rec.setUint16(6, 20, true);           // version needed
      rec.setUint16(8, 0x0808, true);
      rec.setUint16(10, 0, true);
      rec.setUint16(12, e.time, true);
      rec.setUint16(14, e.date, true);
      rec.setUint32(16, e.crc, true);
      rec.setUint32(20, e.size, true);
      rec.setUint32(24, e.size, true);
      rec.setUint16(28, e.nameBytes.length, true);
      rec.setUint32(42, e.offset, true);
      await this._emit(new Uint8Array(rec.buffer));
      await this._emit(e.nameBytes);
    }
    var cdSize = this._offset - cdStart;
    var end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, this._entries.length, true);
    end.setUint16(10, this._entries.length, true);
    end.setUint32(12, cdSize, true);
    end.setUint32(16, cdStart, true);
    await this._emit(new Uint8Array(end.buffer));
    return { entries: this._entries.length, bytes: this._offset };
  };

  var api = { crc32: crc32, crc32Update: crc32Update, ZipWriter: ZipWriter };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.BIZip = api;
})(typeof window !== 'undefined' ? window : globalThis);
