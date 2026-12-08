/* Batch Images — processing worker.
 * One job in, one processed Blob (or an error) out. All heavy work —
 * decode, draw, encode, the target-KB quality search — happens here so
 * the page stays responsive.
 */
importScripts('logic.js');

var L = self.BILogic;

async function decode(blob) {
  try {
    return await createImageBitmap(blob, { imageOrientation: 'from-image' });
  } catch (e) {
    return await createImageBitmap(blob);
  }
}

function drawToCanvas(bitmap, plan, bg) {
  var canvas = new OffscreenCanvas(plan.canvasW, plan.canvasH);
  var ctx = canvas.getContext('2d');
  if (bg) {
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, plan.canvasW, plan.canvasH);
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, plan.offX, plan.offY, plan.drawW, plan.drawH);
  return canvas;
}

self.onmessage = async function (e) {
  var msg = e.data;
  var jobId = msg.jobId;
  var op = msg.op;
  var bitmap = null;
  try {
    bitmap = await decode(msg.blob);
    var inW = bitmap.width;
    var inH = bitmap.height;
    if (inW * inH > L.MP_LIMIT) {
      bitmap.close();
      self.postMessage({ jobId: jobId, ok: false, error: 'too-many-pixels', inW: inW, inH: inH });
      return;
    }

    var plan = L.planResize(inW, inH, op.resize || null);
    var needWhite = op.format === 'image/jpeg' || (op.resize && op.resize.bg);
    var bg = needWhite ? ((op.resize && op.resize.bg) || '#ffffff') : null;

    var outBlob;
    var encodes = 0;
    var exact = null;

    if (op.targetKB && op.targetKB > 0) {
      var targetBytes = op.targetKB * 1000; // strict track: 1 KB = 1000 bytes
      var baseLong = Math.max(plan.canvasW, plan.canvasH);
      var encode = async function (quality, scale) {
        var p = {
          canvasW: Math.max(1, Math.round(plan.canvasW * scale)),
          canvasH: Math.max(1, Math.round(plan.canvasH * scale)),
          drawW: Math.max(1, Math.round(plan.drawW * scale)),
          drawH: Math.max(1, Math.round(plan.drawH * scale)),
          offX: Math.round(plan.offX * scale),
          offY: Math.round(plan.offY * scale)
        };
        var canvas = drawToCanvas(bitmap, p, bg);
        var b = await canvas.convertToBlob({ type: op.format, quality: quality / 100 });
        return { size: b.size, blob: b, w: p.canvasW, h: p.canvasH };
      };
      var res = await L.compressToTarget(encode, targetBytes, { startLongEdge: baseLong, minLongEdge: 320, maxEncodes: 16 });
      outBlob = res.result.blob;
      encodes = res.encodes;
      exact = res.exact;
      var outW = res.result.w;
      var outH = res.result.h;
      bitmap.close();
      self.postMessage({ jobId: jobId, ok: true, blob: outBlob, inW: inW, inH: inH, outW: outW, outH: outH, encodes: encodes, exact: exact });
      return;
    }

    var canvas = drawToCanvas(bitmap, plan, bg);
    outBlob = await canvas.convertToBlob({ type: op.format, quality: (op.quality != null ? op.quality : 90) / 100 });
    bitmap.close();
    if (!outBlob) throw new Error('encode-failed');
    self.postMessage({ jobId: jobId, ok: true, blob: outBlob, inW: inW, inH: inH, outW: plan.canvasW, outH: plan.canvasH, encodes: 1, exact: null });
  } catch (err) {
    if (bitmap) { try { bitmap.close(); } catch (e2) {} }
    self.postMessage({ jobId: jobId, ok: false, error: 'decode-failed', detail: String(err && err.message || err) });
  }
};
