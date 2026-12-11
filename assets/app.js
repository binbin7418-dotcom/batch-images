/* Batch Images — main-thread app.
 * Intake, settings, worker pool, streaming ZIP assembly, beacon.
 * Images are processed locally and never uploaded.
 */
(function () {
  'use strict';
  var L = window.BILogic;
  var Z = window.BIZip;

  var $ = function (id) { return document.getElementById(id); };
  var els = {};
  ['drop', 'fileInput', 'folderInput', 'pickFiles', 'pickFolder', 'queue', 'queueEmpty',
   'preset', 'modeConvert', 'modeResize', 'modeKb', 'format', 'quality', 'qualityVal',
   'resizeKind', 'squareSize', 'edgePx', 'targetKB', 'nameMode', 'prefix', 'run', 'clear',
   'progress', 'progressBar', 'summary', 'statLine', 'failBox', 'failList'
  ].forEach(function (id) { els[id] = $(id); });

  var TOOL = document.body.getAttribute('data-tool') || 'batch';
  var jobs = [];        // {id, file, name, size, sniff, status, note, outName, blob(working)}
  var nextId = 1;
  var running = false;

  /* ---------------- intake ---------------- */
  function isHeic(file) {
    var n = file.name.toLowerCase();
    return file.type === 'image/heic' || file.type === 'image/heif' ||
      n.endsWith('.heic') || n.endsWith('.heif');
  }

  async function sniff(file) {
    try {
      var buf = await file.slice(0, 65536).arrayBuffer();
      return L.sniffDimensions(new Uint8Array(buf));
    } catch (e) { return null; }
  }

  async function addFiles(fileList) {
    var files = Array.prototype.slice.call(fileList || []);
    for (var i = 0; i < files.length; i++) {
      var f = files[i];
      var job = { id: nextId++, file: f, name: f.name, size: f.size, sniff: null, status: 'queued', note: '', outName: '', heic: isHeic(f) };
      job.sniff = await sniff(f);
      if (job.sniff && job.sniff.width * job.sniff.height > L.MP_LIMIT) {
        job.status = 'toobig';
        job.note = 'Over the 48 MP safety limit — will be skipped.';
      }
      if (job.sniff && job.sniff.animated) job.note = 'Animated image: only the first frame is processed.';
      if (!job.sniff && !job.heic && f.size === 0) { job.status = 'bad'; job.note = 'Empty file.'; }
      jobs.push(job);
    }
    render();
  }

  function fmtBytes(n) {
    if (n == null) return '';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / (1024 * 1024)).toFixed(2) + ' MB';
  }

  function statusText(job) {
    switch (job.status) {
      case 'queued': return 'Ready';
      case 'heic': return 'Decoding HEIC…';
      case 'working': return 'Processing…';
      case 'done': return 'Done — ' + job.outW + '×' + job.outH + ', ' + fmtBytes(job.bytesOut);
      case 'failed': return 'Failed — ' + job.note;
      case 'toobig': return 'Skipped — ' + job.note;
      case 'bad': return 'Skipped — ' + job.note;
      default: return job.status;
    }
  }

  function render() {
    els.queue.innerHTML = '';
    jobs.forEach(function (job) {
      var li = document.createElement('li');
      li.className = 'qrow st-' + job.status;
      var dims = job.sniff ? job.sniff.width + '×' + job.sniff.height : (job.heic ? 'HEIC' : 'unknown size');
      li.innerHTML = '<span class="qname"></span><span class="qmeta"></span><span class="qstat"></span>';
      li.querySelector('.qname').textContent = job.name;
      li.querySelector('.qmeta').textContent = dims + ' · ' + fmtBytes(job.size);
      li.querySelector('.qstat').textContent = statusText(job);
      els.queue.appendChild(li);
    });
    els.queueEmpty.style.display = jobs.length ? 'none' : 'block';
    var active = jobs.filter(function (j) { return j.status === 'queued' || j.status === 'toobig' || j.status === 'bad'; }).length;
    els.run.disabled = running || jobs.length === 0;
    els.run.textContent = running ? 'Processing…' : 'Process ' + jobs.length + ' image' + (jobs.length === 1 ? '' : 's') + ' & download ZIP';
    els.statLine.textContent = jobs.length ? jobs.length + ' file(s) selected' + (active < jobs.length ? '' : '') : '';
  }

  /* ---------------- settings ---------------- */
  function currentSettings() {
    var mode = els.modeKb.checked ? 'kb' : (els.modeResize.checked ? 'resize' : 'convert');
    var format = els.format.value;
    var s = {
      mode: mode,
      format: format,
      quality: parseInt(els.quality.value, 10),
      targetKB: mode === 'kb' ? Math.max(5, parseInt(els.targetKB.value, 10) || 100) : 0,
      resize: null,
      nameMode: els.nameMode ? els.nameMode.value : 'keep',
      prefix: els.prefix.value || 'img',
      presetName: els.preset.value
    };
    if (mode === 'resize' || mode === 'kb') {
      if (els.resizeKind.value === 'square') {
        s.resize = { kind: 'square', size: Math.max(64, parseInt(els.squareSize.value, 10) || 2048), noUpscale: true, bg: '#ffffff' };
      } else if (els.resizeKind.value === 'longedge') {
        s.resize = { kind: 'longedge', px: Math.max(64, parseInt(els.edgePx.value, 10) || 1920) };
      }
    }
    return s;
  }

  function applyPreset(name) {
    var p = L.PRESETS[name];
    if (!p) return;
    els.format.value = p.format;
    els.quality.value = p.quality;
    els.qualityVal.textContent = p.quality;
    if (p.resize.kind === 'square') {
      els.modeResize.checked = true;
      els.resizeKind.value = 'square';
      els.squareSize.value = p.resize.size;
    } else {
      els.modeResize.checked = true;
      els.resizeKind.value = 'longedge';
      els.edgePx.value = p.resize.px;
    }
    syncModeVisibility();
  }

  function syncModeVisibility() {
    var mode = els.modeKb.checked ? 'kb' : (els.modeResize.checked ? 'resize' : 'convert');
    document.querySelectorAll('[data-show]').forEach(function (el) {
      el.style.display = el.getAttribute('data-show').split(' ').indexOf(mode) !== -1 ? '' : 'none';
    });
    document.querySelectorAll('[data-kind]').forEach(function (el) {
      el.style.display = el.getAttribute('data-kind') === els.resizeKind.value ? '' : 'none';
    });
  }

  /* ---------------- HEIC (lazy, on demand) ---------------- */
  var heicPromise = null;
  function loadHeic() {
    if (!heicPromise) {
      heicPromise = new Promise(function (resolve, reject) {
        var sc = document.createElement('script');
        sc.src = 'assets/heic2any.min.js';
        sc.onload = function () { resolve(window.heic2any); };
        sc.onerror = function () { reject(new Error('HEIC decoder failed to load')); };
        document.head.appendChild(sc);
      });
    }
    return heicPromise;
  }

  /* ---------------- beacon ---------------- */
  function beacon(payload) {
    try {
      var url = (window.BATCH_CONFIG || {}).beaconEndpoint;
      if (!url) return; // not wired up yet: stay silent, never block the tool
      payload.tool = TOOL;
      payload.ts = new Date().toISOString();
      fetch(url, { method: 'POST', body: JSON.stringify(payload), keepalive: true, headers: { 'Content-Type': 'application/json' } }).catch(function () {});
    } catch (e) { /* beacon must never break the tool */ }
  }

  /* ---------------- run ---------------- */
  async function run() {
    if (running || !jobs.length) return;
    var settings = currentSettings();
    var runnable = jobs.filter(function (j) { return j.status === 'queued'; });
    var manifestRows = [];
    jobs.forEach(function (j, idx) {
      if (j.status === 'toobig' || j.status === 'bad') {
        manifestRows.push({ seq: idx + 1, output: '', source: j.name, status: 'skipped', inW: j.sniff ? j.sniff.width : '', inH: j.sniff ? j.sniff.height : '', bytesIn: j.size, note: j.note });
      }
    });

    // Choose the ZIP sink first, while we still have the click gesture.
    var writeFn, closeFn, memoryParts = null, downloadName = 'batch-images.zip', fellBack = false;
    if (window.showSaveFilePicker) {
      try {
        var handle = await window.showSaveFilePicker({ suggestedName: downloadName, types: [{ description: 'ZIP archive', accept: { 'application/zip': ['.zip'] } }] });
        var writable = await handle.createWritable();
        writeFn = function (bytes) { return writable.write(bytes); };
        closeFn = function () { return writable.close(); };
      } catch (e) {
        // Save dialog unavailable or dismissed: fall back to the in-memory
        // download instead of silently doing nothing.
        memoryParts = [];
        writeFn = function (bytes) { memoryParts.push(bytes.slice()); return Promise.resolve(); };
        closeFn = function () { return Promise.resolve(); };
        fellBack = true;
      }
    } else {
      memoryParts = [];
      writeFn = function (bytes) { memoryParts.push(bytes.slice()); return Promise.resolve(); };
      closeFn = function () { return Promise.resolve(); };
    }

    running = true;
    render();
    var zip = new Z.ZipWriter(writeFn);
    var zipChain = Promise.resolve();
    var doneCount = 0, failCount = 0;

    // HEIC pre-pass: decode to PNG locally, then treat like any other file.
    for (var hi = 0; hi < runnable.length; hi++) {
      var hj = runnable[hi];
      if (!hj.heic) continue;
      hj.status = 'heic';
      render();
      try {
        var heic2any = await loadHeic();
        var converted = await heic2any({ blob: hj.file, toType: 'image/png' });
        hj.workBlob = Array.isArray(converted) ? converted[0] : converted;
        hj.note = (hj.note ? hj.note + ' ' : '') + 'HEIC decoded locally.';
        hj.status = 'queued';
      } catch (e) {
        hj.status = 'failed';
        hj.note = 'HEIC could not be decoded in this browser.';
        failCount++;
        manifestRows.push({ seq: jobs.indexOf(hj) + 1, output: '', source: hj.name, status: 'failed', bytesIn: hj.size, note: hj.note });
      }
      render();
    }

    var work = runnable.filter(function (j) { return j.status === 'queued'; });
    var total = jobs.length;
    // Output names numbered across the whole batch in input order.
    var outIdx = 0;
    var usedNames = {};
    jobs.forEach(function (j) {
      if (j.status !== 'queued') return;
      if (settings.nameMode === 'numbered') {
        j.outName = L.planOutputName(outIdx, total, settings.prefix, L.FORMAT_EXT[settings.format]);
      } else {
        j.outName = L.keepOutputName(j.name, L.FORMAT_EXT[settings.format], usedNames);
      }
      outIdx++;
    });

    var poolSize = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 4) - 1));
    var workers = [];
    var pending = {};
    var msgSeq = 1;
    function spawnWorker() {
      var w = new Worker('assets/worker.js');
      w.onmessage = function (e) {
        var m = e.data;
        var slot = pending[m.jobId];
        if (!slot) return;
        delete pending[m.jobId];
        slot.resolve(m);
        dispatch(w);
      };
      w.onerror = function () {
        Object.keys(pending).forEach(function (id) {
          var slot = pending[id]; delete pending[id];
          slot.resolve({ jobId: Number(id), ok: false, error: 'worker-error' });
        });
        dispatch(w);
      };
      workers.push(w);
      return w;
    }
    var cursor = 0;
    var finished = 0;
    var dispatch = null;
    await new Promise(function (allDone) {
      dispatch = function (w) {
        if (cursor >= work.length) {
          if (finished >= work.length) allDone();
          return;
        }
        var job = work[cursor++];
        job.status = 'working';
        render();
        var mid = msgSeq++;
        pending[mid] = {
          resolve: function (m) {
            finished++;
            if (m.ok) {
              job.status = 'done';
              job.outW = m.outW; job.outH = m.outH; job.bytesOut = m.blob.size;
              doneCount++;
              var row = { seq: jobs.indexOf(job) + 1, output: job.outName, source: job.name, status: 'ok', inW: m.inW, inH: m.inH, outW: m.outW, outH: m.outH, bytesIn: job.size, bytesOut: m.blob.size, note: job.note || '' };
              if (m.exact === false) row.note = (row.note ? row.note + ' ' : '') + 'Target size not reachable; smallest possible output kept.';
              manifestRows.push(row);
              zipChain = zipChain.then(function () { return zip.add(job.outName, m.blob); });
            } else {
              job.status = 'failed';
              job.note = m.error === 'too-many-pixels' ? 'Over the 48 MP safety limit.' : 'Could not be decoded or processed.';
              failCount++;
              manifestRows.push({ seq: jobs.indexOf(job) + 1, output: '', source: job.name, status: 'failed', inW: m.inW || (job.sniff ? job.sniff.width : ''), inH: m.inH || (job.sniff ? job.sniff.height : ''), bytesIn: job.size, note: job.note });
            }
            els.progressBar.style.width = Math.round((finished / Math.max(1, work.length)) * 100) + '%';
            render();
            if (finished >= work.length) allDone();
          }
        };
        w.postMessage({ jobId: mid, blob: job.workBlob || job.file, op: { format: settings.format, quality: settings.quality, targetKB: settings.targetKB, resize: settings.resize } });
      };
      if (!work.length) { allDone(); return; }
      for (var k = 0; k < Math.min(poolSize, work.length); k++) dispatch(spawnWorker());
    });
    workers.forEach(function (w) { w.terminate(); });

    var manifest = L.buildManifest(manifestRows);
    await zipChain;
    await zip.addText('manifest.csv', manifest);
    var zres = await zip.close();
    await closeFn();

    if (memoryParts) {
      var blob = new Blob(memoryParts, { type: 'application/zip' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = downloadName;
      document.body.appendChild(a);
      a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
    }

    running = false;
    els.summary.style.display = 'block';
    els.summary.textContent = 'Batch finished: ' + doneCount + ' converted, ' + failCount + ' failed, ' +
      jobs.filter(function (j) { return j.status === 'toobig' || j.status === 'bad'; }).length + ' skipped. ' +
      'ZIP contains ' + zres.entries + ' files including manifest.csv — every input is accounted for in the manifest.' +
      (fellBack ? ' Note: the save-location dialog was unavailable or dismissed, so the ZIP came down as a standard browser download instead.' : '');
    var failed = manifestRows.filter(function (r) { return r.status !== 'ok'; });
    if (failed.length) {
      els.failBox.style.display = 'block';
      els.failList.innerHTML = '';
      failed.forEach(function (r) {
        var li = document.createElement('li');
        li.textContent = r.source + ' — ' + r.status + (r.note ? ': ' + r.note : '');
        els.failList.appendChild(li);
      });
    }
    beacon({ event: 'batch', batchSize: jobs.length, op: settings.mode, preset: settings.presetName || 'custom', ok: doneCount, failed: failCount });
    render();
  }

  /* ---------------- wiring ---------------- */
  els.pickFiles.addEventListener('click', function () { els.fileInput.click(); });
  els.pickFolder.addEventListener('click', function () { els.folderInput.click(); });
  els.fileInput.addEventListener('change', function () { addFiles(els.fileInput.files); els.fileInput.value = ''; });
  els.folderInput.addEventListener('change', function () { addFiles(els.folderInput.files); els.folderInput.value = ''; });
  ['dragenter', 'dragover'].forEach(function (ev) {
    els.drop.addEventListener(ev, function (e) { e.preventDefault(); els.drop.classList.add('over'); });
  });
  ['dragleave', 'drop'].forEach(function (ev) {
    els.drop.addEventListener(ev, function (e) { e.preventDefault(); els.drop.classList.remove('over'); });
  });
  els.drop.addEventListener('drop', function (e) {
    var items = [];
    if (e.dataTransfer) {
      for (var i = 0; i < e.dataTransfer.files.length; i++) items.push(e.dataTransfer.files[i]);
    }
    addFiles(items);
  });
  els.preset.addEventListener('change', function () { if (els.preset.value !== 'custom') applyPreset(els.preset.value); });
  ['modeConvert', 'modeResize', 'modeKb'].forEach(function (id) {
    els[id].addEventListener('change', syncModeVisibility);
  });
  els.quality.addEventListener('input', function () { els.qualityVal.textContent = els.quality.value; });
  els.resizeKind.addEventListener('change', syncModeVisibility);
  els.run.addEventListener('click', run);
  els.clear.addEventListener('click', function () {
    if (running) return;
    jobs = [];
    els.summary.style.display = 'none';
    els.failBox.style.display = 'none';
    els.progressBar.style.width = '0%';
    render();
  });

  // Page defaults (intent pages set data-default-preset / data-default-mode).
  var dp = document.body.getAttribute('data-default-preset');
  var dm = document.body.getAttribute('data-default-mode');
  if (dm === 'kb') els.modeKb.checked = true;
  else if (dm === 'resize') els.modeResize.checked = true;
  else if (dm === 'convert') els.modeConvert.checked = true;
  if (dp && L.PRESETS[dp]) { els.preset.value = dp; applyPreset(dp); }
  syncModeVisibility();
  render();
})();
