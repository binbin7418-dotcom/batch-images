/* Batch Images — pure logic layer.
 * Shared by the browser app, the worker, and the Node test suite.
 * No DOM, no browser APIs: everything here is testable in Node.
 */
(function (global) {
  'use strict';

  var MP_LIMIT = 48 * 1000 * 1000; // decode guard, teardown spec ~48 MP

  /* ---------- presets ---------- */
  var PRESETS = {
    shopify: {
      label: 'Shopify', format: 'image/jpeg', quality: 90,
      resize: { kind: 'square', size: 2048, noUpscale: true, bg: '#ffffff' }
    },
    amazon: {
      label: 'Amazon', format: 'image/jpeg', quality: 90,
      resize: { kind: 'longedge', px: 2000, minEdge: 1000, bg: '#ffffff' }
    },
    etsy: {
      label: 'Etsy', format: 'image/jpeg', quality: 90,
      resize: { kind: 'longedge', px: 2000, bg: '#ffffff' }
    },
    web: {
      label: 'Web', format: 'image/webp', quality: 80,
      resize: { kind: 'longedge', px: 1920 }
    }
  };

  var FORMAT_EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

  /* ---------- output naming ---------- */
  function seqWidth(total) {
    return Math.max(3, String(Math.max(total, 1)).length);
  }

  // index is 0-based; names look like photo-001.jpg
  function planOutputName(index, total, prefix, ext) {
    var w = seqWidth(total);
    var n = String(index + 1);
    while (n.length < w) n = '0' + n;
    var p = (prefix || 'img').replace(/[\\/:*?"<>|]/g, '').trim() || 'img';
    return p + '-' + n + '.' + ext;
  }

  // Keep the original file name (SKU matching), swapping only the extension.
  // Collisions get -2, -3, ... suffixes. used is a plain object registry.
  function keepOutputName(sourceName, ext, used) {
    var base = String(sourceName || 'image').replace(/\\/g, '/').split('/').pop();
    base = base.replace(/\.[^.]*$/, '').replace(/[\\/:*?"<>|]/g, '').trim() || 'image';
    var name = base + '.' + ext;
    var n = 2;
    while (used && used[name.toLowerCase()]) { name = base + '-' + n + '.' + ext; n++; }
    if (used) used[name.toLowerCase()] = true;
    return name;
  }

  /* ---------- dimension planning ---------- */
  // Square pad: canvas is size x size, image scaled to fit, never upscaled
  // when noUpscale is set, centered.
  function fitSquare(w, h, size, noUpscale) {
    var scale = Math.min(size / w, size / h);
    if (noUpscale) scale = Math.min(scale, 1);
    var drawW = Math.max(1, Math.round(w * scale));
    var drawH = Math.max(1, Math.round(h * scale));
    return {
      canvasW: size, canvasH: size, drawW: drawW, drawH: drawH,
      offX: Math.round((size - drawW) / 2), offY: Math.round((size - drawH) / 2),
      scale: scale
    };
  }

  // Longest-edge resize. px = max longest edge; minEdge (optional) = upscale
  // small images so the longest edge reaches at least minEdge (Amazon zoom).
  function fitLongEdge(w, h, px, minEdge) {
    var L = Math.max(w, h);
    var scale = 1;
    if (L > px) scale = px / L;
    else if (minEdge && L < minEdge) scale = minEdge / L;
    var drawW = Math.max(1, Math.round(w * scale));
    var drawH = Math.max(1, Math.round(h * scale));
    return { canvasW: drawW, canvasH: drawH, drawW: drawW, drawH: drawH, offX: 0, offY: 0, scale: scale };
  }

  function planResize(w, h, resize) {
    if (!resize) return { canvasW: w, canvasH: h, drawW: w, drawH: h, offX: 0, offY: 0, scale: 1 };
    if (resize.kind === 'square') return fitSquare(w, h, resize.size, resize.noUpscale);
    if (resize.kind === 'longedge') return fitLongEdge(w, h, resize.px, resize.minEdge || 0);
    return { canvasW: w, canvasH: h, drawW: w, drawH: h, offX: 0, offY: 0, scale: 1 };
  }

  /* ---------- header dimension sniffing (no full decode) ---------- */
  function u32be(b, o) { return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0; }
  function u16be(b, o) { return (b[o] << 8) | b[o + 1]; }
  function u16le(b, o) { return b[o] | (b[o + 1] << 8); }
  function u24le(b, o) { return b[o] | (b[o + 1] << 8) | (b[o + 2] << 16); }

  // Returns {format, width, height, animated} or null when unknown/corrupt.
  function sniffDimensions(b) {
    if (!b || b.length < 10) return null;
    // PNG
    if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47) {
      if (b.length < 24) return null;
      return { format: 'png', width: u32be(b, 16), height: u32be(b, 20), animated: false };
    }
    // GIF
    if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) {
      var txt = '';
      var lim = Math.min(b.length, 4096);
      for (var i = 0; i < lim; i++) txt += String.fromCharCode(b[i]);
      return { format: 'gif', width: u16le(b, 6), height: u16le(b, 8), animated: txt.indexOf('NETSCAPE') !== -1 };
    }
    // BMP
    if (b[0] === 0x42 && b[1] === 0x4D) {
      if (b.length < 26) return null;
      return { format: 'bmp', width: b[18] | (b[19] << 8) | (b[20] << 16) | (b[21] << 24), height: Math.abs(b[22] | (b[23] << 8) | (b[24] << 16) | (b[25] << 24)), animated: false };
    }
    // JPEG: scan for SOF0/SOF1/SOF2
    if (b[0] === 0xFF && b[1] === 0xD8) {
      var off = 2;
      while (off + 9 < b.length) {
        if (b[off] !== 0xFF) { off++; continue; }
        var marker = b[off + 1];
        if (marker === 0xC0 || marker === 0xC1 || marker === 0xC2) {
          return { format: 'jpeg', width: u16be(b, off + 7), height: u16be(b, off + 5), animated: false };
        }
        if (marker === 0xD8 || marker === 0x01 || (marker >= 0xD0 && marker <= 0xD9)) { off += 2; continue; }
        var len = u16be(b, off + 2);
        if (len < 2) return null;
        off += 2 + len;
      }
      return null;
    }
    // WebP
    if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
        b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) {
      var fourcc = String.fromCharCode(b[12], b[13], b[14], b[15]);
      if (fourcc === 'VP8X') {
        if (b.length < 30) return null;
        return { format: 'webp', width: u24le(b, 24) + 1, height: u24le(b, 27) + 1, animated: !!(b[20] & 0x02) };
      }
      if (fourcc === 'VP8L') {
        if (b.length < 25) return null;
        var v = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24);
        return { format: 'webp', width: (v & 0x3FFF) + 1, height: ((v >> 14) & 0x3FFF) + 1, animated: false };
      }
      if (fourcc === 'VP8 ') {
        if (b.length < 30) return null;
        return { format: 'webp', width: u16le(b, 26) & 0x3FFF, height: u16le(b, 28) & 0x3FFF, animated: false };
      }
      return null;
    }
    return null;
  }

  /* ---------- target-KB compression search ----------
   * encode(quality, scale) -> Promise<{size, ...}>; the caller keeps any
   * payload (e.g. a Blob) attached to the returned object.
   * Strategy (from the teardown): binary-search quality 10..90 at the
   * current scale; if nothing fits, shrink by sqrt(target/last)*0.97 and
   * retry. Hard caps: maxEncodes total encodes, minLongEdge px floor.
   * targetBytes should already use the strict track: targetKB * 1000.
   */
  async function compressToTarget(encode, targetBytes, opts) {
    opts = opts || {};
    var minQ = opts.minQ != null ? opts.minQ : 10;
    var maxQ = opts.maxQ != null ? opts.maxQ : 90;
    var maxEncodes = opts.maxEncodes || 16;
    var minLongEdge = opts.minLongEdge || 320;
    var startLongEdge = opts.startLongEdge || 0; // 0 = unknown, no floor enforcement

    var encodes = 0;
    var scale = 1;
    var smallest = null; // {size, quality, scale, result}

    while (encodes < maxEncodes) {
      var lo = minQ, hi = maxQ, cand = null;
      while (lo <= hi && encodes < maxEncodes) {
        var q = (lo + hi) >> 1;
        var r = await encode(q, scale);
        encodes++;
        if (!smallest || r.size < smallest.size) smallest = { size: r.size, quality: q, scale: scale, result: r };
        if (r.size <= targetBytes) { cand = { quality: q, scale: scale, size: r.size, result: r }; lo = q + 1; }
        else { hi = q - 1; }
      }
      if (cand) return { quality: cand.quality, scale: cand.scale, size: cand.size, result: cand.result, encodes: encodes, exact: true };
      // Nothing fit at this scale: estimate the shrink from the smallest seen.
      if (!smallest) break;
      var factor = Math.sqrt(targetBytes / smallest.size) * 0.97;
      var nextScale = scale * factor;
      if (startLongEdge > 0) {
        var floorScale = minLongEdge / startLongEdge;
        if (nextScale <= floorScale) {
          // One last try pinned at the floor, lowest quality.
          if (encodes < maxEncodes && floorScale < scale) {
            var rf = await encode(minQ, floorScale);
            encodes++;
            return { quality: minQ, scale: floorScale, size: rf.size, result: rf, encodes: encodes, exact: rf.size <= targetBytes };
          }
          return { quality: smallest.quality, scale: smallest.scale, size: smallest.size, result: smallest.result, encodes: encodes, exact: false };
        }
      }
      if (nextScale >= scale) break; // no progress possible
      scale = nextScale;
    }
    if (smallest) return { quality: smallest.quality, scale: smallest.scale, size: smallest.size, result: smallest.result, encodes: encodes, exact: smallest.size <= targetBytes };
    return { quality: minQ, scale: 1, size: Infinity, result: null, encodes: encodes, exact: false };
  }

  /* ---------- manifest ---------- */
  function csvEscape(v) {
    var s = v == null ? '' : String(v);
    if (/[",\n\r]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  // rows: {seq, output, source, status, inW, inH, outW, outH, bytesIn, bytesOut, note}
  function buildManifest(rows) {
    var head = 'seq,output_file,source_file,status,input_width,input_height,output_width,output_height,bytes_in,bytes_out,note';
    var lines = [head];
    rows.slice().sort(function (a, b) { return a.seq - b.seq; }).forEach(function (r) {
      lines.push([r.seq, r.output, r.source, r.status, r.inW || '', r.inH || '', r.outW || '', r.outH || '', r.bytesIn || '', r.bytesOut || '', r.note || ''].map(csvEscape).join(','));
    });
    return lines.join('\r\n') + '\r\n';
  }

  var api = {
    MP_LIMIT: MP_LIMIT,
    PRESETS: PRESETS,
    FORMAT_EXT: FORMAT_EXT,
    seqWidth: seqWidth,
    planOutputName: planOutputName,
    keepOutputName: keepOutputName,
    fitSquare: fitSquare,
    fitLongEdge: fitLongEdge,
    planResize: planResize,
    sniffDimensions: sniffDimensions,
    compressToTarget: compressToTarget,
    csvEscape: csvEscape,
    buildManifest: buildManifest
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.BILogic = api;
})(typeof window !== 'undefined' ? window : globalThis);
