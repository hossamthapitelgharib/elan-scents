/* Élan Editor — media picker (library + upload from the device), shown in the editor window with the editor's own look.
   It talks to the same-origin server (which uses the admin session); only the bytes of a video go on to the storage address the server signed. Used by the right-click menu tools
   whose ui is "media" (replace the image of the selected element) or "media_new" (create something with an image). */
(function () {
  'use strict';
  var css = document.createElement('style');
  css.textContent = [
    /* the original editor file's "مصدر الصورة أو الفيديو" dialog: 420px, cream, gold border, stacked full-width buttons */
    '#elanMediaDlg{width:420px;max-width:94vw;padding:22px;background:#fffdf8;border:1px solid #c6aa70;border-radius:14px;direction:rtl;font-family:Tahoma,Arial}',
    '#elanMediaDlg::backdrop{background:#0005}',
    '#elanMediaDlg h3{color:#87652d}',
    '#elanMediaDlg .note{font-size:12px;line-height:1.7;color:#7d6a49}#elanMediaDlg .note:empty{display:none}',
    /* the standard-size chooser: same cream and gold, the sizes in a two-column grid inside a scrolling list */
    '#elanSizeDlg{width:460px;max-width:94vw;max-height:84vh;padding:18px;background:#fffdf8;border:1px solid #c6aa70;border-radius:14px;direction:rtl;font-family:Tahoma,Arial;overflow:auto}',
    '#elanSizeDlg::backdrop{background:#0005}#elanSizeDlg h3{color:#87652d;margin:0 0 6px}',
    '#elanSizeDlg .note{font-size:12px;line-height:1.7;color:#7d6a49;margin:0 0 10px}',
    '#elanSizeDlg h4{margin:14px 0 6px;color:#87652d;font-size:13px}',
    '#elanSizeDlg .grid{display:grid;grid-template-columns:1fr 1fr;gap:6px}',
    '#elanSizeDlg button{font:inherit;cursor:pointer;border:1px solid #d9c79c;background:#fff;color:#4a3a1a;border-radius:9px;padding:8px 6px;line-height:1.5;unicode-bidi:plaintext;text-align:center}',
    '#elanSizeDlg button:hover,#elanSizeDlg button:focus{background:#f6ecd4;outline:2px solid #c8962a;outline-offset:1px}',
    '#elanSizeDlg button.auto{display:block;width:100%;background:#f6ecd4;font-weight:700}',
    '#elanSizeDlg .grid button.same{grid-column:1/-1;background:#f6ecd4;font-weight:700}#elanSizeDlg .grid button.same .pic{display:none}',
    /* the size the element has now: shaded and outlined, with «الحالي» on it, so it is known before another one is chosen */
    '#elanSizeDlg .cur-note{margin:0 0 10px;padding:7px 10px;border-radius:9px;background:#f6ecd4;color:#4a3a1a;font-size:13px;font-weight:700;direction:rtl}#elanSizeDlg .cur-note bdi{direction:ltr;unicode-bidi:isolate}',
    '#elanSizeDlg button.cur{background:#f3dfae;border-color:#c8962a;box-shadow:inset 0 0 0 2px #c8962a;font-weight:700}#elanSizeDlg button.cur .curTag{display:block;font-size:11px;color:#87652d}',
    '#elanSizeDlg .grid button.cur.keep{grid-column:1/-1}',
    '.shapeBtn .pic{display:flex;align-items:center;justify-content:center;height:32px}.shapeBtn .shape{display:block;box-sizing:border-box;border:1.5px solid #c8962a;background:#fff4d6;border-radius:2px}',
    '.ratioField{margin:10px 0 4px;text-align:right}.ratioField .ratioHead{font-size:13px;font-weight:700;color:#87652d;margin-bottom:6px}',
    '.ratioField .ratioRow{display:flex;flex-wrap:wrap;gap:5px}.ratioField button{font:inherit;cursor:pointer;border:1px solid #d9c79c;background:#fff;color:#4a3a1a;border-radius:8px;padding:3px 6px;line-height:1.3;min-width:54px;text-align:center}',
    '.ratioField button.on{background:#f6ecd4;outline:2px solid #c8962a;outline-offset:0}.ratioField .dim{display:block;font-size:12px;font-weight:700;direction:ltr}.ratioField .lbl{display:none}.ratioField .pic{height:30px}',
    '#elanSizeDlg button .dim{display:block;font-weight:700;direction:ltr}#elanSizeDlg button .lbl{display:block;font-size:11.5px;color:#7d6a49}',
    '#elanSizeDlg .foot{margin-top:14px;display:flex;justify-content:flex-start}#elanSizeDlg .foot button{padding:8px 18px}',
  ].join('\n');
  document.head.appendChild(css);

  /* A name such as «10964.webp» or «عطر 9424.png» must read as written in this right-to-left list: every word made only of Latin letters and digits stays left to right
     (<bdi>), the text itself is unchanged. */
  function nameInto(node, name) {
    var plain = '';                          // Arabic words and spaces stay in one text node; only a Latin/digit word gets its own <bdi>
    String(name == null ? '' : name).split(/(\s+)/).forEach(function (part) {
      if (part && /[A-Za-z0-9]/.test(part) && !/[\u0590-\u08FF]/.test(part)) {
        if (plain) { node.appendChild(document.createTextNode(plain)); plain = ''; }
        var w = document.createElement('bdi'); w.dir = 'ltr'; w.textContent = part; node.appendChild(w);
      } else plain += part;
    });
    if (plain) node.appendChild(document.createTextNode(plain));
    return node;
  }
  function el(tag, text, props) { var x = document.createElement(tag); if (text) x.textContent = text; Object.keys(props || {}).forEach(function (k) { x[k] = props[k]; }); return x; }

  function failure(code) { var e = new Error(code); e.code = code; return e; }
  function messages(isVideo) {
    return { unsupported_type: 'نوع الملف مش مسموح.', file_does_not_match_type: 'الملف مش صورة أو فيديو صالح.', file_too_large: isVideo ? 'الفيديو أكبر من 50 ميجا.' : 'الصورة أكبر من 50 ميجا.', unauthorized: 'انتهت الجلسة، سجلي الدخول تاني.', library_record_failed: 'الملف اترفع لكن تسجيله في المكتبة فشل.', storage_unreachable: 'التخزين مش متاح دلوقتي، جرّبي كمان شوية.', upload_not_found: 'الملف ما وصلش للتخزين. جرّبي تاني.' };
  }
  function postJson(url, data) {
    return fetch(url, { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok || !j.ok) throw failure(j.error || (r.status === 401 ? 'unauthorized' : 'upload_failed')); return j; });
    });
  }
  /* A picture goes up exactly as it was chosen: its own bytes, never redrawn and never saved again in another format (owner, 2026-12-02: the pictures on the hero, the cards and the banner
     were softer than the originals). Until then a PNG or JPEG over 500 KB was redrawn on a canvas and saved as WebP at quality .85: a 2.5 MB original became 280 KB, and the
     colour of single pixels was off by up to 100 of 255 along text and fine edges (PSNR 34-39 dB on the owner's twelve originals). A lossless WebP saves only about 16% on such a
     picture (2.1 MB for 2.5 MB), so nothing is worth changing: the file goes up as it is. A picture the server refuses for its size says so (file_too_large) and the owner decides. */
  /* A picture is small: it goes through the server. It is sent with a request that reports how much has gone (owner, 2026-12-02: «بتغيب قوى قوى» on a 3.7 MB picture, with only «بيترفع...» on
     the screen and nothing to say it was moving): the same file as the body, the same headers and the same answer as before, only the percentage is told. */
  /* A picture over this size (the server's own limit for a picture sent through it, MAX_BYTES in railway/editor-media.js) goes straight to the storage bucket exactly as a video does, up to
     the bucket's 50 MB (owner, 2026-12-04: «لايقبل جودة عالية»: a picture of full quality from a phone or a design tool is often 12-30 MB, and the picker used to refuse everything over 10 MB). */
  /* The editor page tells the picker how much the server takes when the Worker holds the media bucket (R2: window.ELAN_MEDIA_SERVER_BYTES); without it the old limits stand. */
  var VIA_SERVER = window.ELAN_MEDIA_SERVER_BYTES || (window.ELAN_IMAGEKIT_ENABLED ? 50 * 1024 * 1024 : 10 * 1024 * 1024);
  /* A picture or video put on the face of a section card or a perfume card is NOT recorded in the media library (owner, 2026-12-09: the card faces were filling the library and nobody
     asked for them to be kept there): `skipLibrary` sends «X-Media-Library: skip» (a direct upload: library: 'skip' in the done call) and the server stores the file and gives its address
     but adds no media_library row. The file is used by the card in the design; to use it somewhere else the owner uploads it again from that element. */
  async function uploadPicture(file, folder, onProgress, skipLibrary) {
    if (file.size > VIA_SERVER) return uploadDirect(file, onProgress || function () {}, folder, skipLibrary);
    var headers = { 'Content-Type': file.type, 'X-File-Name': encodeURIComponent(file.name) };
    if (folder) headers['X-Media-Category'] = folder;   // the library folder it was uploaded from
    if (skipLibrary) headers['X-Media-Library'] = 'skip';
    var r = await new Promise(function (resolve, reject) {
      var x = new XMLHttpRequest(); x.open('POST', '/api/editor-upload'); x.withCredentials = true;
      Object.keys(headers).forEach(function (k) { x.setRequestHeader(k, headers[k]); });
      if (onProgress) x.upload.onprogress = function (e) { if (e.lengthComputable) onProgress(Math.round(e.loaded / e.total * 100)); };
      x.onload = function () { var body = {}; try { body = JSON.parse(x.responseText); } catch (_) { body = {}; } resolve({ status: x.status, body: body }); };
      x.onerror = function () { reject(failure('upload_failed')); };
      x.send(file);
    });
    if (r.status < 200 || r.status >= 300 || !r.body.ok) throw failure(r.body.error || (r.status === 401 ? 'unauthorized' : 'upload_failed'));
    return r.body.url;
  }
  /* A video, or a picture over 10 MB, goes straight to the storage bucket (the server only signs the upload and, afterwards, checks the stored file and records it),
     so its size is limited by the bucket, not by the Worker. Same upload the Supabase library sends: a form with the file. The bytes are the file's own. */
  async function uploadDirect(file, onProgress, folder, skipLibrary) {
    var s = await postJson('/api/editor-upload-sign', { type: file.type, size: file.size });
    await new Promise(function (resolve, reject) {
      var fd = new FormData(); fd.append('cacheControl', '31536000'); fd.append('', file);
      var x = new XMLHttpRequest(); x.open('PUT', s.uploadUrl);
      x.setRequestHeader('apikey', s.apikey); x.setRequestHeader('Authorization', 'Bearer ' + s.apikey); x.setRequestHeader('x-upsert', 'false');
      x.upload.onprogress = function (e) { if (e.lengthComputable) onProgress(Math.round(e.loaded / e.total * 100)); };
      x.onload = function () { if (x.status >= 200 && x.status < 300) resolve(); else reject(failure(x.status === 413 ? 'file_too_large' : 'upload_failed')); };
      x.onerror = function () { reject(failure('storage_unreachable')); };
      x.send(fd);
    });
    var done = { path: s.path, type: file.type, name: file.name, category: folder || '' };
    if (skipLibrary) done.library = 'skip';
    return (await postJson('/api/editor-upload-done', done)).url;
  }

  window.elanPickMedia = function (opts) {
    opts = opts || {};
    return new Promise(function (resolve) {
      var dlg = el('dialog', '', { id: 'elanMediaDlg' }), done = false;
      var ratioField = null;
      function finish(v) { if (done) return; done = true; if (ratioField) opts.size = ratioField.get() || undefined; try { dlg.close(); } catch (_) { /* closed */ } dlg.remove(); resolve(v || null); }
      dlg.addEventListener('cancel', function () { finish(null); }); dlg.addEventListener('close', function () { finish(null); });
      dlg.appendChild(el('h3', 'مصدر الصورة أو الفيديو'));
      if (opts.ratios && window.elanRatioField) { ratioField = window.elanRatioField(opts.ratios, opts.ratioLabel); dlg.appendChild(ratioField.node); }
      var note = el('p', '', { className: 'note' });
      function source(label, fn) { var b = el('button', label); b.type = 'button'; b.style.cssText = 'display:block;width:100%;margin:9px 0'; b.onclick = fn; dlg.appendChild(b); return b; }
      source('من مكتبة سابابيس', function () { showLibrary(); });
      source('من الجهاز', function () { showUpload(); });
      var slot = null;      // the library list or the file box, added after the buttons
      function put(node) { if (slot) slot.remove(); slot = node; dlg.appendChild(node); }
      if (opts.optional) { var skip = el('button', 'بدون صورة دلوقتي'); skip.type = 'button'; skip.style.cssText = 'display:block;width:100%;margin:9px 0'; skip.onclick = function () { finish(null); }; dlg.appendChild(skip); }
      var close = el('button', 'إلغاء'); close.type = 'button'; close.style.cssText = 'display:block;width:100%;margin:9px 0'; close.onclick = function () { finish(null); }; dlg.appendChild(close);
      dlg.insertBefore(note, close.nextSibling);      // like the original: the message and the list come after the buttons

      /* the library: one full-width button per picture or video (its name), like the original's list */
      function showLibrary() {
        var list = el('div'), more = el('button', 'المزيد'), offset = 0;
        more.type = 'button'; more.style.cssText = 'display:none;width:100%;margin:6px 0';
        list.appendChild(el('h4', 'اختر الميديا')); put(list);
        async function load() {
          note.textContent = 'بيتحمّل...';
          try {
            var r = await fetch('/api/editor-media?kind=all&offset=' + offset, { credentials: 'same-origin', cache: 'no-store' });
            var j = await r.json().catch(function () { return {}; });
            if (!r.ok || !j.ok) throw new Error(r.status === 401 ? 'انتهت الجلسة، سجلي الدخول تاني.' : 'تعذر تحميل المكتبة.');
            offset += j.items.length; note.textContent = '';
            if (!offset) list.appendChild(el('p', 'لا توجد صور أو فيديوهات محفوظة في المكتبة المركزية.'));
            j.items.forEach(function (it) {
              var b = el('button'); nameInto(b, it.title || (it.kind === 'video' ? 'فيديو' : 'صورة')); b.type = 'button'; b.dataset.kind = it.kind || '';
              /* unicode-bidi: «10964.webp» must not read «webp.10964» in the right-to-left list */
              b.style.cssText = 'display:block;width:100%;margin:6px 0;unicode-bidi:plaintext'; b.onclick = function () { finish(it.url); }; list.appendChild(b);
            });
            list.appendChild(more); more.style.display = j.items.length < 24 ? 'none' : 'block';
          } catch (e) { note.textContent = e.message; more.style.display = 'none'; }
        }
        more.onclick = load; load();
      }
      var skipLibrary = opts.library !== true;   // nothing put on an element is recorded in the library (owner, 2026-12-12); the library is filled by «حفظ العنصر في المكتبة» alone
      function showUpload() {
        var f = el('input', '', { type: 'file', accept: 'image/jpeg,image/png,image/webp,image/gif,image/avif,video/mp4,video/webm' });
        note.textContent = 'صور (JPG, PNG, WebP, GIF, AVIF) أو فيديو (MP4, WebM) لحد 50 ميجا، وبتترفع بحجمها وجودتها الأصلية.' + (skipLibrary ? ' والملف ده بيتحط على العنصر ده بس ومش بيتسجّل في المكتبة. لو عايز تحفظ العنصر فيها استخدم «حفظ العنصر في المكتبة» من قائمة الماوس.' : ''); put(f);
        f.onchange = async function () {
          var file = f.files[0]; if (!file) return;
          var isVideo = /^video\//.test(file.type), limit = 50 * 1024 * 1024;
          if (file.size > limit) { note.textContent = isVideo ? 'الفيديو أكبر من 50 ميجا. قصّه أو صغّر حجمه.' : 'الصورة أكبر من 50 ميجا. صدّرها JPG أو WebP بجودة عالية وارفعيها.'; return; }
          /* the time left, worked out from what has gone so far: a big original on a slow line takes a while, and a bare percentage looks like a hang (owner, 2026-12-11: «زمن الرفع طويل جدًا») */
          var mb = (file.size / 1048576).toFixed(1), t0 = Date.now(), told = function (pct) {
            if (pct >= 100) { note.textContent = skipLibrary ? 'وصلت، بتتحط على العنصر...' : 'وصلت، بيتحفظ في المكتبة...'; return; }
            var secs = pct >= 3 ? Math.round((Date.now() - t0) / 1000 * (100 - pct) / pct) : 0, left = secs >= 3 ? (secs >= 90 ? '، باقي حوالي ' + Math.round(secs / 60) + ' دقيقة' : '، باقي حوالي ' + secs + ' ثانية') : '';
            note.textContent = 'بيترفع... ' + pct + '% (' + mb + ' ميجا)' + left;
          };
          note.textContent = 'بيترفع... 0% (' + mb + ' ميجا)';
          try { finish(isVideo ? await uploadDirect(file, told, undefined, skipLibrary) : await uploadPicture(file, undefined, told, skipLibrary)); }
          catch (e) { note.textContent = messages(isVideo)[e.code] || 'الرفع فشل.'; }
        };
      }
      document.body.appendChild(dlg); dlg.showModal();
    });
  };

  /* A picture or a video is only added where there is none (the white base), so replaced files never pile up. This tells the owner so
     before any picking or uploading starts, and offers the delete that clears the way. */
  function busyNotice(element) {
    var dlg = el('dialog', '', { id: 'elanMediaDlg' });
    dlg.appendChild(el('h3', 'العنصر ده فيه ميديا بالفعل'));
    dlg.appendChild(el('div', 'مينفعش ترفعي صورة أو فيديو فوق الموجود، عشان ما يتراكمش حاجات على المنصة. احذفي الميديا الحالية الأول، وبعدين ارفعي الجديدة.', { className: 'note' }));
    var foot = el('div'), del = el('button', 'حذف الميديا الحالية'), close = el('button', 'إلغاء');
    function end() { try { dlg.close(); } catch (_) { /* closed */ } dlg.remove(); }
    del.onclick = function () { end(); if (typeof runLive === 'function') runLive('tool.run', { id: 'media_delete', elementId: element.id }); };
    close.onclick = end; dlg.addEventListener('cancel', end);
    foot.append(del, close); dlg.appendChild(foot);
    document.body.appendChild(dlg); dlg.showModal();
  }

  /* Uploads a file the way the picker does (a picture up to 10 MB through the server, a video or a bigger picture straight to storage) and gives back its address.
     Used by the library to move the old browser-only media into the cloud library. */
  window.elanUploadMediaFile = function (file, onProgress, folder) { return /^video\//.test(file.type) ? uploadDirect(file, onProgress || function () {}, folder) : uploadPicture(file, folder, onProgress); };
  // Menu tool: put a picked image into the selected element.
  window.elanLiveMedia = async function (element, tool) {
    if (element && element.hasMedia) { busyNotice(element); return; }
    /* A picture or video put on any element (the hero, a section, a card, a perfume ad, a banner, a picture or a video of his own) is that element's own and is NOT recorded in the media library
       (owner, 2026-12-12: «أنا مش عايز أي حاجة تترفع تتحفظ في المكتبة، قائمة الماوس فيها عنصر حفظ في المكتبة»; on 9 and 11 December only the card faces, then everything but his own banner / picture / video, had been
       left out). The library is filled by «حفظ العنصر في المكتبة» and by the library window's own upload, nothing else. See uploadPicture. */
    var url = await window.elanPickMedia();
    if (url && typeof runLive === 'function') runLive('element.setMedia', { elementId: element && element.id, src: url });
  };
  /* The dimensions (common shapes: 1:1, 4:3, 16:9, 9:16…, shown as examples) chosen in the editor window; the list comes from the page's own list
     (ElanEditorGeometry.RATIOS). A little drawing with the shape of each one, so nobody has to read numbers. */
  function shapeCell(size, onPick) {
    var ratio = Array.isArray(size.ratio) ? size.ratio : [size.w, size.h];
    var b = el('button', '', { type: 'button', className: 'shapeBtn' }), dim = el('span', '', { className: 'dim' }), lbl = el('span', '', { className: 'lbl' });
    /* «نفس شكل الصورة / الفيديو»: the shape the element's own picture or video has. It has no ratio to read (the numbers are the picture's own pixels), so the words are what is shown. */
    dim.textContent = size.media ? size.label : ratio[0] + ':' + ratio[1]; if (!size.media) nameInto(lbl, size.label);
    var longest = Math.max(ratio[0], ratio[1]), shape = el('span', '', { className: 'shape' }), pic = el('span', '', { className: 'pic' });
    shape.style.width = Math.max(4, Math.round(28 * ratio[0] / longest)) + 'px'; shape.style.height = Math.max(4, Math.round(28 * ratio[1] / longest)) + 'px';
    shape.setAttribute('aria-hidden', 'true'); pic.appendChild(shape);
    if (size.media) b.classList.add('same');
    if (size.keep) { dim.textContent = size.w + ' \u00d7 ' + size.h; lbl.textContent = ''; }   // the element's own size, which is none of the shapes: shown in pixels, choosing it changes nothing
    b.append(pic, dim, lbl);
    if (size.current) { b.classList.add('cur'); b.setAttribute('aria-current', 'true'); b.appendChild(el('span', size.keep ? 'المقاس الحالي' : 'المقاس الحالي ✓', { className: 'curTag' })); if (size.keep) b.classList.add('keep'); }
    b.onclick = function () { onPick(size.keep ? undefined : size.media ? { media: true } : { ratio: [ratio[0], ratio[1]] }); };
    return b;
  }
  window.elanPickSize = function (groups, opts) {
    opts = opts || {};
    return new Promise(function (resolve) {
      var old = document.getElementById('elanSizeDlg'); if (old) old.remove();
      var dlg = el('dialog', '', { id: 'elanSizeDlg' }), done = false;
      function finish(value) { if (done) return; done = true; try { dlg.close(); } catch (_) { /* already closed */ } dlg.remove(); resolve(value); }
      dlg.appendChild(el('h3', opts.title || 'أبعاد العنصر'));
      dlg.appendChild(el('p', 'اختار شكل العنصر. دي أمثلة للأبعاد الشائعة، وتقدر بعدها تكبّر أو تصغّر أي عنصر بالسحب من مربع الركن.', { className: 'note' }));
      var here = (groups || []).map(function (g) { return g.current; }).filter(Boolean)[0];
      if (here) { var cn = el('p', '', { className: 'cur-note' }); cn.appendChild(document.createTextNode('المقاس الحالي للعنصر: ')); var nb = document.createElement('bdi'); nb.textContent = here.w + ' \u00d7 ' + here.h + (here.shape ? ' (' + here.shape + ')' : ''); cn.appendChild(nb); dlg.appendChild(cn); }
      var auto = el('button', opts.auto || 'تلقائي (المقاس الافتراضي)', { type: 'button', className: 'auto' });
      auto.onclick = function () { finish(null); };
      dlg.appendChild(auto);
      (groups || []).forEach(function (group) {
        var grid = el('div', '', { className: 'grid' });
        group.sizes.forEach(function (size) { grid.appendChild(shapeCell(size, finish)); });
        dlg.appendChild(grid);
      });
      var foot = el('div', '', { className: 'foot' }), cancel = el('button', 'إلغاء', { type: 'button' });
      cancel.onclick = function () { finish(undefined); }; foot.appendChild(cancel); dlg.appendChild(foot);
      dlg.addEventListener('cancel', function (ev) { ev.preventDefault(); finish(undefined); });
      dlg.addEventListener('click', function (ev) { if (ev.target === dlg) finish(undefined); });
      document.body.appendChild(dlg); dlg.showModal(); auto.focus();
    });
  };
  /* The same choice as a field inside a panel that already exists (the section panel, the picture panel…): «أبعاد السيكشن» with automatic first, then the shapes.
     get() answers null (automatic) or { ratio: [a, b] }. */
  window.elanRatioField = function (groups, label) {
    var box = el('div', '', { className: 'ratioField' }), chosen = null, buttons = [];
    var head = el('div', label || 'أبعاد العنصر', { className: 'ratioHead' }), row = el('div', '', { className: 'ratioRow' });
    function mark() { buttons.forEach(function (x) { x.btn.setAttribute('aria-pressed', x.value === chosen ? 'true' : 'false'); x.btn.classList.toggle('on', x.value === chosen); }); }
    function add(btn, value) { buttons.push({ btn: btn, value: value }); btn.onclick = function () { chosen = value; mark(); }; row.appendChild(btn); }
    add(el('button', 'تلقائي', { type: 'button', className: 'ratioAuto' }), null);
    (groups || []).forEach(function (group) { group.sizes.forEach(function (size) {
      if (size.keep) return;                                                    // «المقاس الحالي» belongs to the chooser window; a panel field already has its own «تلقائي» and chosen state
      var value = { ratio: Array.isArray(size.ratio) ? size.ratio.slice() : [size.w, size.h] }, b = shapeCell(Object.assign({}, size, { current: false }), function () {});
      b.onclick = null; add(b, value);
    }); });
    box.append(head, row); mark();
    return { node: box, get: function () { return chosen ? { ratio: chosen.ratio.slice() } : null; } };
  };

  // Menu tool: create something (a banner or an image) with an image, at the pointer. The dimensions are chosen inside the picture panel.
  window.elanLiveMediaNew = async function (tool, at) {
    var holder = { optional: tool.id === 'create_banner', ratios: tool.sizes, ratioLabel: tool.id === 'create_banner' ? 'أبعاد البانر' : 'أبعاد الصورة' };
    var url = await window.elanPickMedia(holder);
    if (!url && tool.id !== 'create_banner') return;
    if (typeof runLive === 'function') runLive('tool.run', { id: tool.id, at: at, src: url || undefined, size: holder.size || undefined });
  };
})();
