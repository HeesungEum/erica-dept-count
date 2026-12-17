/**
 * 문제해결형 부트캠프 사업신청서 작성 포털 — 웹 앱 진입점 및 API
 * 화면(HTML)에서 google.script.run.api(action, payload) 로 호출합니다.
 */

function doGet() {
  var t = HtmlService.createTemplateFromFile('Index');
  return t.evaluate()
    .setTitle('부트캠프 사업신청서 작성 포털')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.DEFAULT);
}

function include(name) {
  return HtmlService.createHtmlOutputFromFile(name).getContent();
}

/* ───────────────────────── 공통 ───────────────────────── */

function config_() {
  var c = {};
  Db.all('config').forEach(function (r) { c[r.key] = String(r.value); });
  return c;
}

function currentUser_(cfg) {
  var email = '';
  try { email = Session.getActiveUser().getEmail() || ''; } catch (e) { email = ''; }
  email = String(email).toLowerCase();
  var admins = String(cfg.ADMIN_EMAILS || '').toLowerCase().split(/[,\s;]+/).filter(String);
  var tf = Db.all('tf').filter(function (t) {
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
  try {
    var result = handler(payload, user, cfg);
    return result === undefined ? { ok: true } : result;
  } finally {
    lock.releaseLock();
  }
}

var API_ = {};

/* ───────────────────────── 조회 ───────────────────────── */

API_.bootstrap = function (p, user, cfg) {
  var publicCfg = {};
  ['PORTAL_TITLE', 'DRAFT_DEADLINE', 'FINAL_DEADLINE', 'PAGE_LIMIT', 'MAX_UPLOAD_MB', 'NOTICE', 'SUBMIT_POLICY', 'ALLOWED_DOMAIN']
    .forEach(function (k) { publicCfg[k] = cfg[k] || ''; });
  publicCfg.rootFolderUrl = cfg.ROOT_FOLDER_ID ? 'https://drive.google.com/drive/folders/' + cfg.ROOT_FOLDER_ID : '';
  publicCfg.submitFolderUrl = cfg.SUBMIT_FOLDER_ID ? 'https://drive.google.com/drive/folders/' + cfg.SUBMIT_FOLDER_ID : '';
  if (user.isAdmin) {
    publicCfg.ADMIN_EMAILS = cfg.ADMIN_EMAILS;
    publicCfg.spreadsheetUrl = Db.ss().getUrl();
  }
  var strip = function (rows) { return rows.map(function (r) { delete r._row; return r; }); };
  var tf = strip(Db.all('tf'));
  var profs = strip(Db.all('profs'));
  if (!user.email) {
    // 계정을 알 수 없는 경우 연락처 비노출
    tf.forEach(function (t) { t.phone = ''; t.email = t.email ? '(로그인 필요)' : ''; });
    profs.forEach(function (x) { x.email = ''; });
  }
  return {
    user: user,
    config: publicCfg,
    depts: strip(Db.all('depts')).map(function (d) {
      d.folderUrl = d.folderId ? 'https://drive.google.com/drive/folders/' + d.folderId : '';
      return d;
    }),
    tf: tf,
    items: strip(Db.all('items')),
    points: strip(Db.all('points')),
    assigns: strip(Db.all('assigns')),
    subs: strip(Db.all('subs')),
    profs: profs,
    resources: strip(Db.all('resources')),
    schedule: strip(Db.all('schedule')),
    serverTime: nowStr_()
  };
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
