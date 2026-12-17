/**
 * 문제해결형 부트캠프 사업신청서 작성 포털 — 웹 앱 진입점 및 API
 * 화면(HTML)에서 google.script.run.api(action, payload) 로 호출합니다.
 */

function doGet() {
  var t = HtmlService.createTemplateFromFile('Index');
  // 첫 화면 데이터를 HTML에 같이 실어 보내 왕복 1회로 로딩 (실패하면 화면에서 다시 요청)
  var boot = 'null';
  try {
    boot = JSON.stringify(api('bootstrap')).replace(/</g, '\\u003c').replace(/\u2028|\u2029/g, '');
  } catch (e) { boot = 'null'; }
  t.boot = boot;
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
var SNAP_TABLES_ = ['config', 'depts', 'tf', 'items', 'points', 'assigns', 'subs', 'profs', 'resources', 'schedule'];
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
  return {
    email: email,
    isAdmin: !!email && admins.indexOf(email) >= 0,
    deptIds: tf.map(function (t) { return t.deptId; }),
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
  if (user.isAdmin) {
    publicCfg.ADMIN_EMAILS = cfg.ADMIN_EMAILS;
    var ssId = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
    publicCfg.spreadsheetUrl = ssId ? 'https://docs.google.com/spreadsheets/d/' + ssId + '/edit' : '';
  }
  var tf = snap.tf, profs = snap.profs;
  if (!user.email) {
    // 계정을 알 수 없는 경우 연락처 비노출
    tf = tf.map(function (t) { var c = JSON.parse(JSON.stringify(t)); c.phone = ''; c.email = c.email ? '(로그인 필요)' : ''; return c; });
    profs = profs.map(function (x) { var c = JSON.parse(JSON.stringify(x)); c.email = ''; return c; });
  }
  return {
    user: user,
    config: publicCfg,
    depts: snap.depts.map(function (d) {
      var c = {}; for (var k in d) c[k] = d[k];
      c.folderUrl = d.folderId ? 'https://drive.google.com/drive/folders/' + d.folderId : '';
      return c;
    }),
    tf: tf,
    items: snap.items,
    points: snap.points,
    assigns: snap.assigns,
    subs: snap.subs,
    profs: profs,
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

/* ───────────────────────── TF 명단 ───────────────────────── */

function canEditTf_(user, cfg, deptId) {
  if (user.isAdmin) return true;
  if (user.deptIds.indexOf(deptId) >= 0) return true;
  // 해당 부서에 이메일이 등록된 TF가 아직 없으면 첫 등록 허용(부서 자체 판단으로 지정)
  var registered = Db.all('tf').filter(function (t) { return t.deptId === deptId && t.email && t.status !== '비활성'; });
  return registered.length === 0;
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
    if (!canEditTf_(user, cfg, cur.deptId) || !canEditTf_(user, cfg, rec.deptId)) throw new Error('해당 부서 TF 또는 관리자만 수정할 수 있습니다.');
    Db.update('tf', 'id', p.id, rec);
    log_(user, 'tf.update', p.id + ' ' + rec.name);
  } else {
    if (!canEditTf_(user, cfg, rec.deptId)) throw new Error('해당 부서 TF 또는 관리자만 추가할 수 있습니다.');
    rec.id = newId_('TF');
    rec.createdBy = user.email;
    rec.createdAt = nowStr_();
    Db.insert('tf', rec);
    log_(user, 'tf.add', rec.deptId + ' ' + rec.name);
  }
};

/* ───────────────────────── 참여교수 ───────────────────────── */

API_.saveProf = function (p, user) {
  requireAdmin_(user);
  var rec = {
    name: p.name, college: p.college, dept: p.dept, field: p.field || '', role: p.role || '',
    email: p.email || '', status: p.status || '참여', note: p.note || ''
  };
  if (p.id) {
    Db.update('profs', 'id', p.id, rec);
  } else {
    var all = Db.all('profs');
    rec.id = newId_('P');
    rec.no = all.reduce(function (m, x) { return Math.max(m, Number(x.no) || 0); }, 0) + 1;
    Db.insert('profs', rec);
  }
  log_(user, 'prof.save', rec.name);
};

/* ───────────────────────── 배정·항목 (관리자) ───────────────────────── */

API_.saveAssign = function (p, user) {
  requireAdmin_(user);
  var rec = {
    itemId: p.itemId, pointId: p.pointId || '', deptId: p.deptId, role: p.role || '협조',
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
  var RANK = { '주관': 3, '협조': 2, '자료제공': 1 };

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
