/**
 * 문제해결형 부트캠프 사업신청서 작성 포털 — 웹 앱 진입점 및 API
 * 화면(HTML)에서 google.script.run.api(action, payload) 로 호출합니다.
 */

function doGet(e) {
  var t = HtmlService.createTemplateFromFile('Index');
  // 첫 화면 데이터를 HTML에 같이 실어 보내 왕복 1회로 로딩 (실패하면 화면에서 다시 요청)
  var boot = 'null';
  try {
    boot = JSON.stringify(api('bootstrap')).replace(/</g, '\\u003c').replace(/\u2028|\u2029/g, '');
  } catch (e) { boot = 'null'; }
  t.boot = boot;
  // 메일 링크 등에서 ?page=dept 로 열면 해당 화면으로 바로 이동(Apps Script는 # 해시가 전달되지 않음)
  var pg = String((e && e.parameter && e.parameter.page) || '').replace(/[^a-z]/g, '');
  t.start = JSON.stringify(pg);
  return t.evaluate()
    .setTitle('문제해결형 부트캠프 사업신청서 작성 포털')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.DEFAULT);
}

function include(name) {
  return HtmlService.createHtmlOutputFromFile(name).getContent();
}

/* ───────────────────────── 공통 ───────────────────────── */

/* ───────────── 스냅샷 캐시 ─────────────
 * 화면에 필요한 모든 시트를 한 번에 읽어 CacheService에 보관합니다.
 * - 조회: 캐시에 있으면 시트를 전혀 읽지 않음
 * - 포털에서 저장: 즉시 캐시를 다시 만듦
 * - 시트를 직접 고친 경우: 최대 CACHE_SECONDS 뒤 반영, 또는 관리 화면 [캐시 새로고침]
 */
var SNAP_TABLES_ = ['config', 'depts', 'tf', 'items', 'points', 'assigns', 'subs', 'profs', 'profHist', 'resources', 'schedule', 'collabs', 'evi'];
var CACHE_SECONDS_ = 600;
var CHUNK_ = 25000; // 글자 수(한글 3바이트 기준 항목당 100KB 한도 이내)
var SNAP_ = null;

function snapshot_() {
  if (SNAP_) return SNAP_;
  var cache = CacheService.getScriptCache();
  var meta = cache.get('snap_meta');
  if (meta) {
    var m = meta.split('|'), n = Number(m[0]), stamp = m[1], keys = [];
    for (var i = 0; i < n; i++) keys.push('snap_' + stamp + '_' + i);
    var got = cache.getAll(keys);
    if (keys.every(function (k) { return got[k] != null; })) {
      try { SNAP_ = JSON.parse(keys.map(function (k) { return got[k]; }).join('')); return SNAP_; } catch (e) { /* 재생성 */ }
    }
  }
  return rebuildSnapshot_();
}

function rebuildSnapshot_() {
  var snap = {};
  SNAP_TABLES_.forEach(function (t) {
    snap[t] = Db.all(t).map(function (r) { delete r._row; return r; });
  });
  SNAP_ = snap;
  try {
    var json = JSON.stringify(snap), stamp = String(Date.now()), put = {}, n = 0;
    for (var i = 0; i < json.length; i += CHUNK_) put['snap_' + stamp + '_' + (n++)] = json.slice(i, i + CHUNK_);
    var cache = CacheService.getScriptCache();
    cache.putAll(put, CACHE_SECONDS_ + 60);
    cache.put('snap_meta', n + '|' + stamp, CACHE_SECONDS_);
  } catch (e) { /* 캐시 실패 시에도 동작은 계속 */ }
  return snap;
}

/** 쓰기 후: 바뀐 표만 다시 읽어 스냅샷·캐시를 갱신(전체 재조회 없음) */
function patchSnapshot_(tables) {
  var snap = snapshot_();
  var changed = false;
  tables.forEach(function (t) {
    if (SNAP_TABLES_.indexOf(t) < 0) return;
    snap[t] = Db.all(t).map(function (r) { delete r._row; return r; });
    changed = true;
  });
  if (!changed) return;
  var cache = CacheService.getScriptCache();
  var old = cache.get('snap_meta'), oldKeys = [];
  if (old) { var om = old.split('|'); for (var j = 0; j < Number(om[0]); j++) oldKeys.push('snap_' + om[1] + '_' + j); }
  try {
    var json = JSON.stringify(snap), stamp = String(Date.now()), put = {}, n = 0;
    for (var i = 0; i < json.length; i += CHUNK_) put['snap_' + stamp + '_' + (n++)] = json.slice(i, i + CHUNK_);
    cache.putAll(put, CACHE_SECONDS_ + 60);
    cache.put('snap_meta', n + '|' + stamp, CACHE_SECONDS_);
    if (oldKeys.length) cache.removeAll(oldKeys);
  } catch (e) { invalidateSnapshot_(); }
}

function invalidateSnapshot_() {
  SNAP_ = null;
  Db.clearMemo();
  var cache = CacheService.getScriptCache();
  var old = cache.get('snap_meta');
  var keys = ['snap_meta'];
  if (old) {
    var om = old.split('|');
    for (var j = 0; j < Number(om[0]); j++) keys.push('snap_' + om[1] + '_' + j);
  }
  cache.removeAll(keys);
}

function config_() {
  var c = {};
  snapshot_().config.forEach(function (r) { c[r.key] = String(r.value); });
  return c;
}

function currentUser_(cfg) {
  var email = '';
  try { email = Session.getActiveUser().getEmail() || ''; } catch (e) { email = ''; }
  email = String(email).toLowerCase();
  var admins = String(cfg.ADMIN_EMAILS || '').toLowerCase().split(/[,\s;]+/).filter(String);
  var tf = snapshot_().tf.filter(function (t) {
    return t.status !== '비활성' && String(t.email).toLowerCase() === email && email;
  });
  var evis = String(cfg.EVIDENCE_EMAILS || '').toLowerCase().split(/[,\s;]+/).filter(String);
  return {
    email: email,
    isAdmin: !!email && admins.indexOf(email) >= 0,
    isEvidence: !!email && evis.indexOf(email) >= 0,   // 증빙총괄담당자: 전체 조회·내려받기만 가능
    deptIds: tf.map(function (t) { return t.deptId; }).filter(function (v, i, a) { return a.indexOf(v) === i; }),
    name: tf.length ? tf[0].name : ''
  };
}

function requireAdmin_(user) {
  if (!user.isAdmin) throw new Error('관리자만 할 수 있는 작업입니다.');
}

function requireDomain_(user, cfg) {
  if (!user.email) throw new Error('로그인 계정을 확인할 수 없습니다. 학교 구글 계정으로 접속해 주세요.');
  var dom = String(cfg.ALLOWED_DOMAIN || '').trim().toLowerCase();
  if (dom && user.email.split('@')[1] !== dom) throw new Error(dom + ' 계정만 사용할 수 있습니다.');
}

function canActForDept_(user, cfg, deptId) {
  if (user.isAdmin) return true;
  if (user.deptIds.indexOf(deptId) >= 0) return true;
  if (cfg.SUBMIT_POLICY === 'tf') return false;
  return true;
}

function log_(user, action, detail) {
  try {
    Db.insert('log', { at: nowStr_(), email: user.email, action: action, detail: String(detail).slice(0, 500) });
  } catch (e) { /* 로그 실패는 무시 */ }
}

/**
 * 단일 진입점. 모든 쓰기 작업은 스크립트 잠금 안에서 처리합니다.
 */
function api(action, payload) {
  payload = payload || {};
  var cfg = config_();
  var user = currentUser_(cfg);
  var handler = API_[action];
  if (!handler) throw new Error('알 수 없는 요청: ' + action);
  if (action === 'bootstrap') return handler(payload, user, cfg);
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  var result;
  try {
    snapshot_();           // 캐시에서 먼저 읽어 둠(없을 때만 시트 조회)
    Db.takeDirty();
    result = handler(payload, user, cfg);
    if (action === 'refreshCache') { invalidateSnapshot_(); rebuildSnapshot_(); }
    else patchSnapshot_(Db.takeDirty());
  } finally {
    lock.releaseLock();
  }
  // 저장 후 최신 데이터를 함께 돌려주어 화면이 다시 요청하지 않도록
  cfg = config_();
  user = currentUser_(cfg);
  return { result: result === undefined ? { ok: true } : result, data: API_.bootstrap({}, user, cfg) };
}

var API_ = {};

/* ───────────────────────── 조회 ───────────────────────── */

API_.bootstrap = function (p, user, cfg) {
  var snap = snapshot_();
  var publicCfg = {};
  ['PORTAL_TITLE', 'DRAFT_DEADLINE', 'FINAL_DEADLINE', 'PAGE_LIMIT', 'MAX_UPLOAD_MB', 'NOTICE', 'SUBMIT_POLICY', 'ALLOWED_DOMAIN']
    .forEach(function (k) { publicCfg[k] = cfg[k] || ''; });
  publicCfg.rootFolderUrl = cfg.ROOT_FOLDER_ID ? 'https://drive.google.com/drive/folders/' + cfg.ROOT_FOLDER_ID : '';
  publicCfg.submitFolderUrl = cfg.SUBMIT_FOLDER_ID ? 'https://drive.google.com/drive/folders/' + cfg.SUBMIT_FOLDER_ID : '';
  if (user.isAdmin || user.isEvidence) {
    publicCfg.evidenceFolderUrl = cfg.EVIDENCE_FOLDER_ID ? 'https://drive.google.com/drive/folders/' + cfg.EVIDENCE_FOLDER_ID : '';
  }
  if (user.isAdmin) {
    publicCfg.EVIDENCE_EMAILS = cfg.EVIDENCE_EMAILS || '';
    publicCfg.ADMIN_EMAILS = cfg.ADMIN_EMAILS;
    var ssId = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
    publicCfg.spreadsheetUrl = ssId ? 'https://docs.google.com/spreadsheets/d/' + ssId + '/edit' : '';
  }
  var tf = snap.tf, profs = snap.profs;
  var items = snap.items, points = snap.points, assigns = snap.assigns, subs = snap.subs;
  var collabs = snap.collabs, evi = snap.evi;
  var viewAll = user.isAdmin || user.isEvidence;   // 증빙총괄담당자도 전체 내용 조회 가능(읽기 전용)
  if (!viewAll) {
    // TF 담당자에게는 자기 부서와 관련된 내용만 내려줌(서버에서 걸러 다른 부서 정보는 전송되지 않음)
    var mine = {}; user.deptIds.forEach(function (id) { mine[id] = true; });
    assigns = assigns.filter(function (a) { return mine[a.deptId]; });
    var ownLevel = {}, ownPoint = {};
    assigns.forEach(function (a) { if (a.pointId) ownPoint[a.pointId] = true; else ownLevel[a.itemId] = true; });
    items = items.filter(function (it) { return assigns.some(function (a) { return a.itemId === it.id; }); });
    var itemIds = {}; items.forEach(function (it) { itemIds[it.id] = true; });
    points = points.filter(function (pt) { return itemIds[pt.itemId] && (ownLevel[pt.itemId] || ownPoint[pt.id]); });
    subs = subs.filter(function (s) { return mine[s.deptId]; });
    tf = tf.filter(function (t) { return mine[t.deptId]; });
    collabs = collabs.filter(function (x) { return mine[x.fromDept] || mine[x.toDept]; });
    evi = evi.filter(function (x) { return mine[x.deptId]; });
  }
  if (!user.email) {
    // 계정을 알 수 없는 경우 연락처 비노출
    tf = tf.map(function (t) { var c = JSON.parse(JSON.stringify(t)); c.phone = ''; c.email = c.email ? '(로그인 필요)' : ''; return c; });
    profs = profs.map(function (x) { var c = JSON.parse(JSON.stringify(x)); c.email = ''; return c; });
  }
  var mailable = {};   // 협조 요청 메일을 받을 TF가 있는 부서
  snap.tf.forEach(function (t) { if (t.status !== '비활성' && isEmail_(t.email)) mailable[t.deptId] = true; });
  return {
    user: user,
    config: publicCfg,
    depts: snap.depts.map(function (d) {
      var c = {}; for (var k in d) c[k] = d[k];
      var own = viewAll || user.deptIds.indexOf(d.id) >= 0;
      c.folderUrl = own && d.folderId ? 'https://drive.google.com/drive/folders/' + d.folderId : '';
      if (!own) c.folderId = '';
      c.hasMail = !!mailable[d.id];
      return c;
    }),
    tf: tf,
    items: items,
    points: points,
    assigns: assigns,
    subs: subs,
    collabs: collabs,
    evi: evi,
    profs: profs,
    profHist: (snap.profHist || []).map(function (h) { return user.isAdmin ? h : { id: h.id, at: h.at, profId: h.profId, name: h.name, action: h.action, changes: h.changes }; }),
    resources: snap.resources,
    schedule: snap.schedule,
    serverTime: nowStr_()
  };
};

/** 관리자: 시트를 직접 수정한 뒤 즉시 반영 */
API_.refreshCache = function (p, user) {
  requireAdmin_(user);
};

/* ───────────────────────── 제출 ───────────────────────── */

function deptFolder_(cfg, dept) {
  if (dept.folderId) {
    try { return DriveApp.getFolderById(dept.folderId); } catch (e) { /* 폴더가 지워졌으면 새로 생성 */ }
  }
  var parent = DriveApp.getFolderById(cfg.SUBMIT_FOLDER_ID);
  var name = (dept.order ? ('00' + Math.round(Number(dept.order) / 10)).slice(-2) + '_' : '') + dept.name;
  var folder = childFolder_(parent, name);
  Db.update('depts', 'id', dept.id, { folderId: folder.getId() });
  return folder;
}

function safeName_(s) {
  return String(s).replace(/[\\/:*?"<>|#%\r\n]+/g, '_').trim();
}

/**
 * payload: { deptId, itemId, pointIds[], name, memo, files:[{name, mimeType, data(base64)}] }
 * 저장 위치: 02_부서별 제출 / {부서} / [항목ID]_{부서약칭}_v{버전}_{yyyyMMdd-HHmm}_{원본파일명}
 */
API_.submit = function (p, user, cfg) {
  requireDomain_(user, cfg);
  var dept = Db.all('depts').filter(function (d) { return d.id === p.deptId; })[0];
  if (!dept) throw new Error('부서를 선택하세요.');
  if (!canActForDept_(user, cfg, dept.id)) throw new Error(dept.name + ' TF 명단에 등록된 계정만 제출할 수 있습니다.');
  var item = Db.all('items').filter(function (i) { return i.id === p.itemId; })[0];
  if (!item) throw new Error('작성항목을 선택하세요.');
  if (!p.files || !p.files.length) throw new Error('첨부 파일이 없습니다.');
  if (!String(p.name || '').trim()) throw new Error('제출자 성명을 입력하세요.');

  var maxBytes = (Number(cfg.MAX_UPLOAD_MB) || 40) * 1024 * 1024;
  var folder = deptFolder_(cfg, dept);
  var prev = Db.all('subs').filter(function (s) { return s.deptId === dept.id && s.itemId === item.id; });
  var version = prev.reduce(function (m, s) { return Math.max(m, Number(s.version) || 0); }, 0) + 1;
  var stamp = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyyMMdd-HHmm');
  var at = nowStr_();
  var saved = [];

  p.files.forEach(function (f) {
    var bytes = Utilities.base64Decode(f.data);
    if (bytes.length > maxBytes) throw new Error(f.name + ': 파일이 너무 큽니다(최대 ' + cfg.MAX_UPLOAD_MB + 'MB).');
    var fname = '[' + item.id + ']_' + safeName_(dept.short || dept.name) + '_v' + version + '_' + stamp + '_' + safeName_(f.name);
    var blob = Utilities.newBlob(bytes, f.mimeType || 'application/octet-stream', fname);
    var file = folder.createFile(blob);
    file.setDescription('작성항목: ' + item.id + ' ' + item.title + '\n제출: ' + p.name + ' (' + user.email + ')\n메모: ' + (p.memo || ''));
    var row = {
      id: newId_('S'), at: at, itemId: item.id, pointIds: (p.pointIds || []).join(','), deptId: dept.id,
      name: String(p.name).trim(), email: user.email, version: version, fileName: fname,
      fileId: file.getId(), url: file.getUrl(), memo: p.memo || '', status: '제출완료',
      review: '', reviewer: '', reviewedAt: ''
    };
    Db.insert('subs', row);
    saved.push(row);
  });
  log_(user, 'submit', dept.name + ' / ' + item.id + ' v' + version + ' (' + saved.length + '개 파일)');
  return { saved: saved, folderUrl: folder.getUrl() };
};

/** 검토 상태 변경 (관리자): 제출완료 → 검토중 → 보완요청 | 반영완료 */
API_.reviewSubmission = function (p, user) {
  requireAdmin_(user);
  var r = Db.update('subs', 'id', p.id, {
    status: p.status, review: p.review || '', reviewer: user.email, reviewedAt: nowStr_()
  });
  if (!r) throw new Error('제출 건을 찾을 수 없습니다.');
  log_(user, 'review', p.id + ' → ' + p.status);
  delete r._row;
  return r;
};

/** 본인 제출 취소(관리자 또는 제출자). 드라이브 파일은 휴지통으로 이동 */
API_.withdrawSubmission = function (p, user) {
  var s = Db.all('subs').filter(function (x) { return x.id === p.id; })[0];
  if (!s) throw new Error('제출 건을 찾을 수 없습니다.');
  if (!user.isAdmin && String(s.email).toLowerCase() !== user.email) throw new Error('본인이 제출한 건만 취소할 수 있습니다.');
  if (['반영완료'].indexOf(s.status) >= 0 && !user.isAdmin) throw new Error('반영완료된 건은 관리자에게 요청하세요.');
  try { DriveApp.getFileById(s.fileId).setTrashed(true); } catch (e) { /* 이미 삭제 */ }
  Db.update('subs', 'id', s.id, { status: '취소', review: (s.review ? s.review + ' / ' : '') + '제출자 취소 ' + nowStr_() });
  log_(user, 'withdraw', s.id);
};

/* ───────────────────────── 증빙자료 ───────────────────────── */

/** 항목 순서대로의 챕터 목록 */
function chapterList_() {
  var seen = {}, out = [];
  Db.all('items').sort(function (a, b) { return Number(a.order) - Number(b.order); }).forEach(function (it) {
    if (it.chapter && !seen[it.chapter]) { seen[it.chapter] = 1; out.push(it.chapter); }
  });
  return out;
}

function chapterFolderName_(chapter, idx) {
  return ('0' + (idx + 1)).slice(-2) + '_' + safeName_(chapter).slice(0, 60);
}

function chapterFolder_(cfg, chapter) {
  var idx = chapterList_().indexOf(chapter);
  var parent = DriveApp.getFolderById(cfg.EVIDENCE_FOLDER_ID);
  return childFolder_(parent, chapterFolderName_(chapter, idx < 0 ? 98 : idx));
}

/**
 * 챕터별 증빙자료 업로드.
 * 저장 위치: 04_증빙자료(챕터별) / NN_{챕터} / [증빙]_{항목ID|공통}_{부서약칭}_{yyyyMMdd-HHmm}_{원본파일명}
 * payload: { deptId, chapter, itemId?, title, memo?, name, files:[{name,mimeType,data}] }
 */
API_.submitEvidence = function (p, user, cfg) {
  requireDomain_(user, cfg);
  if (!cfg.EVIDENCE_FOLDER_ID) throw new Error('증빙자료 폴더가 없습니다. Apps Script 편집기에서 setup()을 다시 실행하세요.');
  var dept = Db.all('depts').filter(function (d) { return d.id === p.deptId; })[0];
  if (!dept) throw new Error('부서를 선택하세요.');
  if (!canActForDept_(user, cfg, dept.id)) throw new Error(dept.name + ' TF 명단에 등록된 계정만 등록할 수 있습니다.');
  var chapters = chapterList_();
  if (chapters.indexOf(p.chapter) < 0) throw new Error('챕터를 선택하세요.');
  var items = Db.all('items');
  var item = null;
  if (p.itemId) {
    item = items.filter(function (i) { return i.id === p.itemId && i.chapter === p.chapter; })[0];
    if (!item) throw new Error('선택한 챕터에 없는 항목입니다.');
  }
  if (!user.isAdmin) {
    // 우리 부서에 배정된 항목이 있는 챕터에만 등록
    var mineIds = {};
    Db.all('assigns').forEach(function (a) { if (a.deptId === dept.id) mineIds[a.itemId] = true; });
    var ok = items.some(function (i) { return i.chapter === p.chapter && mineIds[i.id]; });
    if (!ok) throw new Error('우리 부서에 배정된 항목이 없는 챕터입니다.');
  }
  if (!String(p.title || '').trim()) throw new Error('증빙 내용(무엇에 대한 증빙인지)을 입력하세요.');
  if (!String(p.name || '').trim()) throw new Error('등록자 성명을 입력하세요.');
  if (!p.files || !p.files.length) throw new Error('첨부 파일이 없습니다.');

  var maxBytes = (Number(cfg.MAX_UPLOAD_MB) || 40) * 1024 * 1024;
  var folder = chapterFolder_(cfg, p.chapter);
  var stamp = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyyMMdd-HHmm');
  var at = nowStr_(), saved = [];
  p.files.forEach(function (f) {
    var bytes = Utilities.base64Decode(f.data);
    if (bytes.length > maxBytes) throw new Error(f.name + ': 파일이 너무 큽니다(최대 ' + cfg.MAX_UPLOAD_MB + 'MB).');
    var fname = '[증빙]_' + (item ? item.id : '공통') + '_' + safeName_(dept.short || dept.name) + '_' + stamp + '_' + safeName_(f.name);
    var file = folder.createFile(Utilities.newBlob(bytes, f.mimeType || 'application/octet-stream', fname));
    file.setDescription('챕터: ' + p.chapter + (item ? '\n항목: ' + item.id + ' ' + item.title : '') + '\n증빙: ' + p.title + '\n등록: ' + p.name + ' (' + user.email + ') / ' + dept.name + '\n메모: ' + (p.memo || ''));
    var row = {
      id: newId_('E'), at: at, chapter: p.chapter, itemId: item ? item.id : '', deptId: dept.id, title: String(p.title).trim(),
      name: String(p.name).trim(), email: user.email, fileName: fname, fileId: file.getId(), url: file.getUrl(), memo: p.memo || '', status: '등록'
    };
    Db.insert('evi', row);
    saved.push(row);
  });
  log_(user, 'evidence.submit', dept.name + ' / ' + p.chapter + (item ? ' / ' + item.id : '') + ' (' + saved.length + '개)');
  return { saved: saved, folderUrl: folder.getUrl() };
};

API_.withdrawEvidence = function (p, user) {
  var e = Db.all('evi').filter(function (x) { return x.id === p.id; })[0];
  if (!e) throw new Error('증빙 건을 찾을 수 없습니다.');
  if (!user.isAdmin && String(e.email).toLowerCase() !== user.email && user.deptIds.indexOf(e.deptId) < 0) {
    throw new Error('등록한 부서 또는 관리자만 삭제할 수 있습니다.');
  }
  try { DriveApp.getFileById(e.fileId).setTrashed(true); } catch (x) { /* 이미 삭제 */ }
  Db.update('evi', 'id', e.id, { status: '취소' });
  log_(user, 'evidence.withdraw', e.id);
};

/**
 * 증빙총괄담당자 지정(관리자 전용).
 * 지정된 사람은 전체 내용 조회·다운로드만 가능하며(부서 지정·검토·삭제 등 관리 불가),
 * 부서별 제출 폴더·증빙 폴더·자료실·취합본 폴더의 '보기' 권한이 구글 드라이브에서 함께 부여됩니다.
 */
API_.saveEvidenceManagers = function (p, user, cfg) {
  requireAdmin_(user);
  var list = String(p.emails || '').toLowerCase().split(/[,\s;]+/).filter(String);
  var bad = list.filter(function (e) { return !isEmail_(e); });
  if (bad.length) throw new Error('이메일 형식을 확인하세요: ' + bad.join(', '));
  list = list.filter(function (v, i, a) { return a.indexOf(v) === i; });
  var before = String(cfg.EVIDENCE_EMAILS || '').toLowerCase().split(/[,\s;]+/).filter(String);
  var value = list.join(', ');
  if (!Db.update('config', 'key', 'EVIDENCE_EMAILS', { value: value })) {
    Db.insert('config', { key: 'EVIDENCE_EMAILS', value: value, note: '증빙총괄담당자 이메일(쉼표 구분). 전체 조회·내려받기만 가능, 관리 권한 없음' });
  }
  var folders = ['SUBMIT_FOLDER_ID', 'EVIDENCE_FOLDER_ID', 'MERGE_FOLDER_ID'].map(function (k) { return cfg[k]; }).filter(String);
  var failed = [];
  var adds = list.filter(function (e) { return before.indexOf(e) < 0; });
  var removes = before.filter(function (e) { return list.indexOf(e) < 0; });
  folders.forEach(function (fid) {
    var f;
    try { f = DriveApp.getFolderById(fid); } catch (e) { return; }
    adds.forEach(function (e) { try { f.addViewer(e); } catch (x) { if (failed.indexOf(e) < 0) failed.push(e); } });
    removes.forEach(function (e) { try { f.removeViewer(e); } catch (x) { /* 이미 없음 */ } });
  });
  // 자료실 폴더는 TF·관리자와 함께 syncLibraryAccess_에서 관리
  var cfg2 = {}; Object.keys(cfg).forEach(function (k) { cfg2[k] = cfg[k]; }); cfg2.EVIDENCE_EMAILS = value;
  var lib = syncLibraryAccess_(cfg2);
  lib.failed.forEach(function (e) { if (failed.indexOf(e) < 0) failed.push(e); });
  log_(user, 'evidence.managers', value);
  return { emails: list, shareFailed: failed };
};

/* ───────────────────────── TF 명단 ───────────────────────── */

// TF 추가는 관리자 전용. 기존 TF 정보 수정은 관리자 또는 해당 부서 TF만 가능.
function canEditTf_(user, deptId) {
  return !!user.isAdmin || user.deptIds.indexOf(deptId) >= 0;
}

API_.saveTf = function (p, user, cfg) {
  requireDomain_(user, cfg);
  if (!p.deptId) throw new Error('부서를 선택하세요.');
  if (!String(p.name || '').trim()) throw new Error('성명을 입력하세요.');
  var rec = {
    deptId: p.deptId, position: p.position || '', name: String(p.name).trim(), role: p.role || '실무',
    email: String(p.email || '').trim().toLowerCase(), phone: p.phone || '', duty: p.duty || '',
    status: p.status || '활성', note: p.note || ''
  };
  if (p.id) {
    var cur = Db.all('tf').filter(function (t) { return t.id === p.id; })[0];
    if (!cur) throw new Error('대상을 찾을 수 없습니다.');
    if (!canEditTf_(user, cur.deptId)) throw new Error('해당 부서 TF 또는 관리자만 수정할 수 있습니다.');
    // 부서 이동·소속 변경은 관리자만
    if (!user.isAdmin && rec.deptId !== cur.deptId) throw new Error('소속 부서 변경은 관리자만 할 수 있습니다.');
    Db.update('tf', 'id', p.id, rec);
    log_(user, 'tf.update', p.id + ' ' + rec.name);
  } else {
    if (!user.isAdmin) throw new Error('TF 명단 추가는 관리자만 할 수 있습니다. 추가가 필요하면 관리자(IC-PBL교수학습센터·교육전략기획팀)에 요청하세요.');
    rec.id = newId_('TF');
    rec.createdBy = user.email;
    rec.createdAt = nowStr_();
    Db.insert('tf', rec);
    log_(user, 'tf.add', rec.deptId + ' ' + rec.name);
  }
  // 자료실 열람·다운로드 권한을 TF 명단과 맞춤(이메일이 새로 생기거나 비활성·변경된 경우)
  var lib = syncLibraryAccess_(cfg);
  return { shareFailed: lib.failed };
};

/* ───────────────────────── 참여교수 ───────────────────────── */

var PROF_LABELS_ = { name: '성명', college: '단과대학', dept: '학과·학부', field: '전공계열', role: '참여역할', email: '이메일', status: '상태', note: '비고' };

API_.saveProf = function (p, user) {
  requireAdmin_(user);
  var rec = {
    name: p.name, college: p.college, dept: p.dept, field: p.field || '', role: p.role || '',
    email: p.email || '', status: p.status || '참여', note: p.note || ''
  };
  var now = nowStr_(), action, changes = [];
  rec.updatedAt = now;
  rec.updatedBy = user.email;
  if (p.id) {
    var cur = Db.all('profs').filter(function (x) { return x.id === p.id; })[0];
    if (!cur) throw new Error('대상을 찾을 수 없습니다.');
    Object.keys(PROF_LABELS_).forEach(function (k) {
      var a = String(cur[k] == null ? '' : cur[k]), b = String(rec[k] == null ? '' : rec[k]);
      if (a === b) return;
      changes.push(k === 'email' ? '이메일 변경' : PROF_LABELS_[k] + ': ' + (a || '(없음)') + ' → ' + (b || '(없음)'));
    });
    if (!changes.length) { delete rec.updatedAt; delete rec.updatedBy; return { unchanged: true }; }
    action = (cur.status !== '제외' && rec.status === '제외') ? '제외' : '수정';
    Db.update('profs', 'id', p.id, rec);
    rec.id = p.id;
  } else {
    var all = Db.all('profs');
    rec.id = newId_('P');
    rec.no = all.reduce(function (m, x) { return Math.max(m, Number(x.no) || 0); }, 0) + 1;
    Db.insert('profs', rec);
    action = '추가';
    changes.push(rec.college + ' ' + rec.dept + (rec.role ? ' / ' + rec.role : ''));
  }
  Db.insert('profHist', { id: newId_('PH'), at: now, profId: rec.id, name: rec.name, action: action, changes: changes.join('; ').slice(0, 800), by: user.email });
  log_(user, 'prof.save', rec.name);
};

/* ───────────────────────── 배정·항목 (관리자) ───────────────────────── */

API_.saveAssign = function (p, user) {
  requireAdmin_(user);
  var rec = {
    itemId: p.itemId, pointId: p.pointId || '', deptId: p.deptId, role: '주관',
    basis: p.basis || '관리자 지정', state: p.state || '확정', note: p.note || '',
    updatedBy: user.email, updatedAt: nowStr_()
  };
  if (p.id) {
    Db.update('assigns', 'id', p.id, rec);
  } else {
    rec.id = newId_('A');
    Db.insert('assigns', rec);
  }
  log_(user, 'assign.save', rec.itemId + (rec.pointId ? ' ' + rec.pointId : '') + ' ' + rec.deptId + ' ' + rec.role);
};

API_.deleteAssign = function (p, user) {
  requireAdmin_(user);
  Db.remove('assigns', 'id', p.id);
  log_(user, 'assign.delete', p.id);
};

function isEmail_(s) { return /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(String(s || '').trim()); }

function escHtml_(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (ch) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
  });
}

var MAIL_ATTACH_MAX_MB_ = 15;

/**
 * 협조 요청: 주관 부서(또는 관리자)가 작성 중 다른 부서의 자료가 필요할 때 보냅니다.
 * - 상대 부서 TF 담당자(이메일 등록자)에게 메일 발송(캡처·파일 첨부 가능). 회신은 요청자에게 전달됩니다.
 * - 상대 부서의 작성 항목(아젠다)으로는 추가되지 않습니다. 받은 자료는 주관 부서가 최종 제출본에 포함합니다.
 * payload: { itemId, pointId?, deptIds[], message, due?, fromDept?, files?:[{name,mimeType,data}] }
 */
API_.requestCollab = function (p, user, cfg) {
  requireDomain_(user, cfg);
  var item = Db.all('items').filter(function (i) { return i.id === p.itemId; })[0];
  if (!item) throw new Error('항목을 찾을 수 없습니다.');
  var point = null;
  if (p.pointId) {
    point = Db.all('points').filter(function (x) { return x.id === p.pointId && x.itemId === item.id; })[0];
    if (!point) throw new Error('작성요소를 찾을 수 없습니다.');
  }
  var message = String(p.message || '').trim();
  if (!message) throw new Error('어떤 자료가 필요한지 설명을 입력하세요.');
  var targets = (p.deptIds || (p.deptId ? [p.deptId] : [])).filter(function (v, i, a) { return v && a.indexOf(v) === i; });
  if (!targets.length) throw new Error('협조를 요청할 부서를 선택하세요.');

  var fromDept = '';
  if (user.isAdmin) {
    fromDept = p.fromDept || '';
  } else {
    var lead = Db.all('assigns').filter(function (a) {
      return a.itemId === item.id && a.role === '주관' && user.deptIds.indexOf(a.deptId) >= 0 && (!a.pointId || a.pointId === (p.pointId || ''));
    })[0];
    if (!lead) throw new Error('해당 항목(작성요소)의 주관 부서 TF 담당자만 협조를 요청할 수 있습니다.');
    fromDept = lead.deptId;
  }
  // 첨부(캡처 이미지·파일)
  var blobs = [], names = [], total = 0;
  (p.files || []).forEach(function (f) {
    var bytes = Utilities.base64Decode(f.data || '');
    total += bytes.length;
    if (total > MAIL_ATTACH_MAX_MB_ * 1024 * 1024) throw new Error('첨부 파일 합계가 ' + MAIL_ATTACH_MAX_MB_ + 'MB를 넘습니다. 용량을 줄여 주세요.');
    var nm = safeName_(f.name || ('첨부' + (blobs.length + 1)));
    blobs.push(Utilities.newBlob(bytes, f.mimeType || 'application/octet-stream', nm));
    names.push(nm);
  });
  if (blobs.length > 10) throw new Error('첨부는 10개까지 가능합니다.');

  var depts = Db.all('depts');
  var deptById = {}; depts.forEach(function (d) { deptById[d.id] = d; });
  var tfAll = Db.all('tf');
  var results = [];
  targets.forEach(function (did) {
    var dept = deptById[did];
    if (!dept) throw new Error('부서를 찾을 수 없습니다: ' + did);
    if (did === fromDept) throw new Error('자기 부서에는 협조를 요청할 수 없습니다.');
    var mail = sendCollabMail_(cfg, user, dept, deptById[fromDept], item, point, message, p.due, tfAll, blobs);
    Db.insert('collabs', {
      id: newId_('C'), itemId: item.id, pointId: p.pointId || '', fromDept: fromDept, toDept: did, message: message,
      due: p.due || '', files: names.join(', '), reqBy: user.email, reqAt: nowStr_(), mailed: mail.status
    });
    results.push({ deptId: did, dept: dept.name, status: mail.status, to: mail.to });
    log_(user, 'collab.request', item.id + (p.pointId ? ' ' + p.pointId : '') + ' → ' + dept.name + ' [' + mail.status + '] 첨부 ' + names.length);
  });
  return { requested: results };
};

API_.deleteCollab = function (p, user) {
  var x = Db.all('collabs').filter(function (r) { return r.id === p.id; })[0];
  if (!x) throw new Error('대상을 찾을 수 없습니다.');
  if (!user.isAdmin && String(x.reqBy).toLowerCase() !== user.email && user.deptIds.indexOf(x.fromDept) < 0) {
    throw new Error('관리자 또는 요청한 부서만 삭제할 수 있습니다.');
  }
  Db.remove('collabs', 'id', p.id);
  log_(user, 'collab.delete', p.id);
};

function sendCollabMail_(cfg, user, dept, fromDept, item, point, message, due, tfAll, blobs) {
  var to = tfAll.filter(function (t) { return t.deptId === dept.id && t.status !== '비활성' && isEmail_(t.email); })
    .map(function (t) { return String(t.email).trim(); })
    .filter(function (v, i, a) { return a.indexOf(v) === i; });
  if (!to.length) return { status: '수신자 없음', to: [] };
  var fromName = fromDept ? fromDept.name : '관리자';
  var title = item.id + ' ' + item.title;
  var scope = point ? ('작성요소 ' + point.no + ' — ' + point.text) : '(항목 전체)';
  var subject = '[' + (cfg.PORTAL_TITLE || '사업신청서 작성 포털') + '] 협조 요청 — ' + title + ' (' + fromName + ')';
  var dueTxt = due ? String(due).slice(0, 10) : '';
  var nAtt = blobs ? blobs.length : 0;
  var text = dept.name + ' TF 담당자님,\n\n' + fromName + '에서 사업신청서 작성 중 아래와 같이 협조(자료 제공)를 요청했습니다.\n\n' +
    '■ 작성항목: ' + title + '\n■ 작성 범위: ' + scope + '\n■ 요청 부서: ' + fromName + ' (' + user.email + ')\n' +
    (dueTxt ? '■ 회신 기한: ' + dueTxt + '\n' : '') + (nAtt ? '■ 첨부: ' + nAtt + '개 (필요 부분 캡처·파일)\n' : '') +
    '\n■ 필요한 자료 / 요청 내용\n' + message + '\n\n' +
    '이 메일에 회신하여 자료를 보내주세요. 회신은 요청 부서(' + user.email + ')로 전달되며, 포털에 별도로 제출하실 필요는 없습니다.';
  var html = '<div style="font-family:Malgun Gothic,Apple SD Gothic Neo,sans-serif;font-size:14px;line-height:1.6;color:#222">' +
    '<p>' + escHtml_(dept.name) + ' TF 담당자님,</p><p><b>' + escHtml_(fromName) + '</b>에서 사업신청서 작성 중 아래와 같이 협조(자료 제공)를 요청했습니다.</p>' +
    '<table style="border-collapse:collapse;font-size:14px">' +
    '<tr><td style="padding:4px 12px 4px 0;color:#666">작성항목</td><td><b>' + escHtml_(title) + '</b></td></tr>' +
    '<tr><td style="padding:4px 12px 4px 0;color:#666">작성 범위</td><td>' + escHtml_(scope) + '</td></tr>' +
    '<tr><td style="padding:4px 12px 4px 0;color:#666">요청 부서</td><td>' + escHtml_(fromName) + ' (' + escHtml_(user.email) + ')</td></tr>' +
    (dueTxt ? '<tr><td style="padding:4px 12px 4px 0;color:#666">회신 기한</td><td><b>' + escHtml_(dueTxt) + '</b></td></tr>' : '') +
    (nAtt ? '<tr><td style="padding:4px 12px 4px 0;color:#666">첨부</td><td>' + nAtt + '개 (필요 부분 캡처·파일)</td></tr>' : '') + '</table>' +
    '<p style="margin:14px 0 4px;color:#666">필요한 자료 / 요청 내용</p>' +
    '<div style="border-left:4px solid #1a5296;background:#f3f7fc;padding:10px 14px;white-space:pre-wrap">' + escHtml_(message) + '</div>' +
    '<p><b>이 메일에 회신</b>하여 자료를 보내주세요. 회신은 요청 부서(' + escHtml_(user.email) + ')로 전달되며, 포털에 별도로 제출하실 필요는 없습니다.</p></div>';
  try {
    var opt = { to: to.join(','), subject: subject, body: text, htmlBody: html, name: '부트캠프 사업신청서 포털' };
    if (nAtt) opt.attachments = blobs;
    if (isEmail_(user.email)) { opt.replyTo = user.email; opt.cc = user.email; }
    MailApp.sendEmail(opt);
    return { status: '발송', to: to };
  } catch (e) {
    return { status: '실패: ' + String(e.message || e).slice(0, 80), to: to };
  }
}

API_.saveItem = function (p, user) {
  requireAdmin_(user);
  var patch = {};
  ['pages', 'kind', 'due', 'note', 'title'].forEach(function (k) { if (p.hasOwnProperty(k)) patch[k] = p[k]; });
  if (!Db.update('items', 'id', p.id, patch)) throw new Error('항목을 찾을 수 없습니다.');
  log_(user, 'item.save', p.id);
};

API_.saveDept = function (p, user) {
  requireAdmin_(user);
  if (!p.name) throw new Error('부서명을 입력하세요.');
  var rec = { name: p.name, short: p.short || p.name, type: p.type || '작성', active: p.active || 'Y', note: p.note || '' };
  if (p.id && Db.all('depts').some(function (d) { return d.id === p.id; })) {
    Db.update('depts', 'id', p.id, rec);
  } else {
    var depts = Db.all('depts');
    rec.id = p.id || newId_('D');
    rec.order = depts.reduce(function (m, d) { return Math.max(m, Number(d.order) || 0); }, 0) + 10;
    rec.folderId = '';
    Db.insert('depts', rec);
  }
  log_(user, 'dept.save', rec.name);
};

/* ───────────────────────── 자료실 ───────────────────────── */

/**
 * 자료실 폴더 접근 권한 동기화: TF 명단(비활성 제외)에 이메일이 등록된 사람, 관리자, 증빙총괄담당자에게
 * 자료실 폴더의 '보기(열람·다운로드)' 권한을 부여합니다. 명단에서 빠진 사람은 이 기능이 부여했던 권한만 회수합니다.
 * 폴더 단위라 이후 올리는 파일에도 자동 적용됩니다. 반환: { shared:[신규 부여], removed:[회수], failed:[실패] }
 */
function syncLibraryAccess_(cfg) {
  var out = { shared: [], removed: [], failed: [] };
  if (!cfg.RESOURCE_FOLDER_ID) return out;
  var folder;
  try { folder = DriveApp.getFolderById(cfg.RESOURCE_FOLDER_ID); } catch (e) { return out; }
  var split = function (s) { return String(s || '').toLowerCase().split(/[,\s;]+/).filter(String); };
  var desired = {};
  Db.all('tf').forEach(function (t) { if (t.status !== '비활성' && isEmail_(t.email)) desired[String(t.email).trim().toLowerCase()] = 1; });
  split(cfg.ADMIN_EMAILS).concat(split(cfg.EVIDENCE_EMAILS)).forEach(function (e) { if (isEmail_(e)) desired[e] = 1; });
  var prev = split(cfg.LIBRARY_SHARED);
  var keep = [];
  Object.keys(desired).forEach(function (e) {
    if (prev.indexOf(e) >= 0) { keep.push(e); return; }
    try { folder.addViewer(e); keep.push(e); out.shared.push(e); } catch (x) { out.failed.push(e); }
  });
  prev.forEach(function (e) {
    if (desired[e]) return;
    try { folder.removeViewer(e); } catch (x) { /* 이미 없음 */ }
    out.removed.push(e);
  });
  var value = keep.join(', ');
  if (value !== split(cfg.LIBRARY_SHARED).join(', ')) {
    if (!Db.update('config', 'key', 'LIBRARY_SHARED', { value: value })) {
      Db.insert('config', { key: 'LIBRARY_SHARED', value: value, note: '자료실 폴더 보기 권한이 부여된 계정(자동 관리, 직접 수정 금지)' });
    }
  }
  return out;
}

/** 관리자: TF 담당자에게 안내 메일 발송 (수신자는 숨은참조, 회신은 발송 관리자에게) */
API_.sendTfMail = function (p, user, cfg) {
  requireAdmin_(user);
  var subject = String(p.subject || '').trim(), body = String(p.body || '').trim();
  if (!subject) throw new Error('메일 제목을 입력하세요.');
  if (!body) throw new Error('메일 내용을 입력하세요.');
  if (subject.length > 200) throw new Error('제목이 너무 깁니다.');
  if (body.length > 20000) throw new Error('내용이 너무 깁니다.');
  if (!isEmail_(user.email)) throw new Error('발송 관리자의 이메일을 확인할 수 없습니다.');
  var pick = (p.deptIds && p.deptIds.length) ? p.deptIds : null;
  var to = Db.all('tf').filter(function (t) {
    return t.status !== '비활성' && isEmail_(t.email) && (!pick || pick.indexOf(t.deptId) >= 0);
  }).map(function (t) { return String(t.email).trim().toLowerCase(); })
    .filter(function (v, i, a) { return a.indexOf(v) === i; });
  var test = !!p.test;
  if (!test && !to.length) throw new Error('선택한 부서에 이메일이 등록된 TF가 없습니다.');
  try {
    var left = MailApp.getRemainingDailyQuota();
    if (!test && left < to.length) throw new Error('오늘 남은 메일 발송 한도(' + left + '건)보다 수신자(' + to.length + '명)가 많습니다. 부서를 나눠 발송하거나 내일 발송하세요.');
  } catch (e) { if (/발송 한도/.test(String(e.message))) throw e; }
  var link = '';
  if (p.withLink) { try { link = ScriptApp.getService().getUrl() + '?page=submit'; } catch (e2) { link = ''; } }
  var text = body + (link ? '\n\n포털 열기: ' + link : '');
  var html = '<div style="font-family:Malgun Gothic,Apple SD Gothic Neo,sans-serif;font-size:14px;line-height:1.7;color:#222;white-space:pre-wrap">' + escHtml_(body) + '</div>' +
    (link ? '<p style="margin:18px 0"><a href="' + escHtml_(link) + '" style="background:#1a5296;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none;font-weight:bold">포털 부서별 제출 열기</a></p>' : '');
  var opt = { to: user.email, subject: (test ? '[테스트] ' : '') + subject, body: text, htmlBody: html, replyTo: user.email, name: '부트캠프 사업신청서 포털' };
  if (!test) opt.bcc = to.join(',');
  try { MailApp.sendEmail(opt); }
  catch (e3) { throw new Error('메일 발송 실패: ' + String(e3.message || e3).slice(0, 120)); }
  log_(user, test ? 'tfmail.test' : 'tfmail.send', subject + ' / ' + (test ? '테스트' : to.length + '명'));
  return { sent: test ? 1 : to.length, test: test };
};

/** 관리자: 자료실 권한을 즉시 다시 맞춤 */
API_.syncLibrary = function (p, user, cfg) {
  requireAdmin_(user);
  var r = syncLibraryAccess_(cfg);
  log_(user, 'library.sync', '부여 ' + r.shared.length + ' / 회수 ' + r.removed.length + ' / 실패 ' + r.failed.length);
  return { shared: r.shared, removed: r.removed, shareFailed: r.failed };
};

/** 관리자: 추진 일정 추가·수정·삭제 (대시보드 D-day 카드와 일정에 반영) */
API_.saveSchedule = function (p, user) {
  requireAdmin_(user);
  var re = /^\d{4}-\d{2}-\d{2}$/;
  var start = String(p.start || '').trim(), end = String(p.end || '').trim();
  if (!re.test(start)) throw new Error('시작일을 입력하세요.');
  if (end && !re.test(end)) throw new Error('종료일 형식이 올바르지 않습니다.');
  if (end && end < start) throw new Error('종료일이 시작일보다 빠릅니다.');
  if (!String(p.title || '').trim()) throw new Error('제목을 입력하세요.');
  var rec = { start: start, end: end, title: String(p.title).trim(), type: p.type || '행사', note: p.note || '' };
  if (p.id) {
    if (!Db.update('schedule', 'id', p.id, rec)) throw new Error('일정을 찾을 수 없습니다.');
  } else {
    rec.id = newId_('S');
    Db.insert('schedule', rec);
  }
  log_(user, 'schedule.save', rec.title + ' ' + start);
};

API_.deleteSchedule = function (p, user) {
  requireAdmin_(user);
  if (!Db.remove('schedule', 'id', p.id)) throw new Error('일정을 찾을 수 없습니다.');
  log_(user, 'schedule.delete', p.id);
};

API_.saveResource = function (p, user, cfg) {
  requireAdmin_(user);
  var rec = { category: p.category || '기타', title: p.title, desc: p.desc || '', url: p.url || '' };
  if (!rec.title) throw new Error('제목을 입력하세요.');
  if (p.file && p.file.data) {
    var folder = DriveApp.getFolderById(cfg.RESOURCE_FOLDER_ID);
    var blob = Utilities.newBlob(Utilities.base64Decode(p.file.data), p.file.mimeType || 'application/octet-stream', safeName_(p.file.name));
    var file = folder.createFile(blob);
    rec.fileId = file.getId();
    rec.url = file.getUrl();
  }
  if (p.id) {
    Db.update('resources', 'id', p.id, rec);
  } else {
    var all = Db.all('resources');
    rec.id = newId_('R');
    rec.order = all.reduce(function (m, x) { return Math.max(m, Number(x.order) || 0); }, 0) + 10;
    rec.createdBy = user.email;
    rec.createdAt = nowStr_();
    Db.insert('resources', rec);
  }
  log_(user, 'resource.save', rec.title);
};

API_.deleteResource = function (p, user) {
  requireAdmin_(user);
  Db.remove('resources', 'id', p.id);
  log_(user, 'resource.delete', p.id);
};

/* ───────────────────────── 목차 순서 합본 패키지 ───────────────────────── */

/**
 * 각 (항목 × 부서)의 최신 버전 제출 파일을 목차 순서대로 번호를 붙여
 * 03_취합·편집본/합본_일시/ 폴더로 복사하고, 누락 현황이 담긴 '합본 순서표' 시트를 함께 만듭니다.
 * 원본 제출 파일은 그대로 두며, 한글 파일(hwpx)을 하나로 합치지는 않습니다.
 * 파일명: 0010_I-1_대학의 비전 및 목표_기획평가_v2.hwpx
 */
API_.buildMergePack = function (p, user, cfg) {
  requireAdmin_(user);
  if (!cfg.MERGE_FOLDER_ID) throw new Error('설정 시트에 MERGE_FOLDER_ID가 없습니다. setup()을 다시 실행하세요.');
  var snap = snapshot_();
  var deptById = {};
  snap.depts.forEach(function (d) { deptById[d.id] = d; });
  var items = snap.items.slice().sort(function (a, b) { return Number(a.order) - Number(b.order); });
  var subs = snap.subs.filter(function (s) { return s.status !== '취소'; });
  var RANK = { '주관': 3, '협조': 2 };

  var stamp = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyyMMdd-HHmm');
  var folder = childFolder_(DriveApp.getFolderById(cfg.MERGE_FOLDER_ID), '합본_' + stamp);

  var rows = [['순서', '장', '항목ID', '항목명', '배정쪽수', '부서', '역할', '상태', '제출자', '제출일시', '버전', '합본 파일명', '비고']];
  var seq = 0, copied = 0, missing = [], notHangul = 0;

  items.forEach(function (it) {
    if (it.kind === '해당없음') return;
    var role = {}, lead = {};   // role: 가장 높은 역할 / lead: 항목 단위(추진 개요) 역할 — 정렬 우선
    snap.assigns.forEach(function (a) {
      if (a.itemId !== it.id || a.state === '제안') return;
      if ((RANK[a.role] || 0) > (RANK[role[a.deptId]] || 0)) role[a.deptId] = a.role;
      if (!a.pointId && (RANK[a.role] || 0) > (RANK[lead[a.deptId]] || 0)) lead[a.deptId] = a.role;
    });
    var byDept = {};
    subs.forEach(function (s) { if (s.itemId === it.id) (byDept[s.deptId] = byDept[s.deptId] || []).push(s); });
    var ids = Object.keys(role);
    Object.keys(byDept).forEach(function (d) { if (ids.indexOf(d) < 0) ids.push(d); });
    ids.sort(function (a, b) {
      return ((RANK[lead[b] || role[b]] || 0) - (RANK[lead[a] || role[a]] || 0)) ||
        ((lead[b] ? 1 : 0) - (lead[a] ? 1 : 0)) ||   // 항목 전체 담당 부서를 작성요소 일부 담당보다 앞에
        ((RANK[role[b]] || 0) - (RANK[role[a]] || 0)) ||
        (Number((deptById[a] || {}).order || 0) - Number((deptById[b] || {}).order || 0));
    });
    var wrote = false;
    ids.forEach(function (did) {
      var dept = deptById[did] || { name: did, short: did };
      var list = byDept[did] || [];
      if (!list.length) {
        if (role[did] === '주관' || role[did] === '협조') {
          rows.push(['', it.chapter, it.id, it.title, it.pages, dept.name, role[did], '미제출', '', '', '', '', '']);
          missing.push({ itemId: it.id, title: it.title, dept: dept.name, role: role[did] });
        }
        return;
      }
      var maxV = list.reduce(function (m, s) { return Math.max(m, Number(s.version) || 0); }, 0);
      list.filter(function (s) { return (Number(s.version) || 0) === maxV; })
        .sort(function (a, b) { return String(a.at).localeCompare(String(b.at)); })
        .forEach(function (s) {
          seq += 10;
          var m = /\.[A-Za-z0-9]+$/.exec(s.fileName || '');
          var ext = m ? m[0] : '';
          var title = safeName_(it.title).slice(0, 30);
          var name = ('0000' + seq).slice(-4) + '_' + it.id + '_' + title + '_' + safeName_(dept.short || dept.name) + '_v' + maxV + ext;
          var note = role[did] ? '' : '배정 외 제출';
          if (!/^\.hwpx?$/i.test(ext)) { notHangul++; note = (note ? note + ' / ' : '') + '한글 파일 아님'; }
          try {
            DriveApp.getFileById(s.fileId).makeCopy(name, folder);
            copied++;
          } catch (e) {
            name = ''; note = (note ? note + ' / ' : '') + '복사 실패(원본 삭제됨?)';
          }
          rows.push([seq, it.chapter, it.id, it.title, it.pages, dept.name, role[did] || '', s.status, s.name, s.at, maxV, name, note]);
          wrote = true;
        });
    });
    if (!ids.length && it.kind === '본문') {
      rows.push(['', it.chapter, it.id, it.title, it.pages, '(배정 부서 없음)', '', '미배정', '', '', '', '', '']);
      missing.push({ itemId: it.id, title: it.title, dept: '(배정 부서 없음)', role: '' });
    }
  });

  var sheetUrl = '';
  var book = SpreadsheetApp.create('합본 순서표_' + stamp);
  var sh = book.getSheets()[0];
  sh.setName('합본 순서');
  sh.getRange(1, 1, rows.length, rows[0].length).setValues(rows);
  sh.getRange(1, 1, 1, rows[0].length).setFontWeight('bold').setBackground('#e8f0fb');
  sh.setFrozenRows(1);
  DriveApp.getFileById(book.getId()).moveTo(folder);
  sheetUrl = book.getUrl();

  log_(user, 'mergepack', folder.getName() + ' / 복사 ' + copied + ' / 누락 ' + missing.length);
  return { folderName: folder.getName(), folderUrl: folder.getUrl(), sheetUrl: sheetUrl, copied: copied, missing: missing, notHangul: notHangul };
};
