/**
 * AiBL 관리 포털 — Google Apps Script 서버 코드
 *
 * 구조
 *  - 화면: Index.html (+ Styles.html, Guide.html), 화면 로직: ClientApp.gs
 *  - 데이터: 구글 시트 'AiBL 포털 데이터' (setup() 이 자동 생성)
 *  - 파일: 드라이브 폴더 (아무에게도 공유하지 않음. 이 스크립트가 권한을 확인한 뒤에만 주고받음)
 *  - 배포: 웹 앱, "다음 사용자 인증 정보로 실행: 나", "액세스 권한: 한양대학교 내 모든 사용자"
 *
 * 권한 4단계 (모든 판정은 이 파일의 서버 코드에서 함)
 *  - 열람      : @hanyang.ac.kr 계정이면 누구나 — 자료실, 가이드라인, 공개 우수사례
 *  - 담당자    : 교과목의 delegates 에 등록된 사람 — 해당 교과목만 대리 열람·업로드
 *  - 관리자    : 교과목의 ownerEmail(선정 교수자) — 본인 교과목 열람·업로드, 담당자 지정
 *  - 최종관리자: '권한' 시트에 role=super 로 등록된 사람 — 모든 권한
 */

/* ───────────── 설정 (필요하면 여기만 수정) ───────────── */
const CONFIG = {
  ALLOWED_DOMAIN: 'hanyang.ac.kr',
  // 파일을 보관할 드라이브 폴더 ID (공유 드라이브 폴더 권장).
  // 폴더 주소 https://drive.google.com/drive/folders/XXXX 의 XXXX 부분. 비워 두면 setup() 이 내 드라이브에 새 폴더를 만듭니다.
  ROOT_FOLDER_ID: '1lYIPfeKROsdKnC8VRG2fG_3Ft54dOUpJ',
  PROGRAM: {
    name: '연구실심화실습 AiBL 파일럿 수업',
    currentTerm: '2026-2',
    budgetLabel: 'AI 학습지원비',
    budgetLimit: 1000000,          // 지원금(원). 집행 합계가 이보다 적으면 주의 안내
    reportDeadline: '2026-12-31',  // 결과보고서 제출 기한
    maxFileMB: 20,                 // 파일 1개 최대 크기
    contact: '교육전략기획팀 (내선 4614)'
  }
};

const KINDS = { application: '신청서', report: '결과보고서', receipt: '영수증', other: '기타증빙' };
const RES_CATS = ['공문', '가이드라인', '서식', '기타'];
const REVIEW = ['', '검토중', '보완요청', '확인완료', '지급완료'];
const LOCKED_REVIEW = ['확인완료', '지급완료'];
const CASE_KEYS = ['enrollment', 'feedback', 'measure', 'critical', 'lab', 'ethics', 'budget', 'issues', 'outcomes', 'improve', 'shareable'];

// 시트 이름과 열(1행 머리글). 열 이름은 바꾸지 마세요. 열 순서는 바뀌어도 동작합니다.
const SCHEMA = {
  '교과목': ['id', 'term', 'courseNo', 'classNo', 'title', 'dept', 'professor', 'ownerEmail', 'delegates', 'budgetItems',
    'budgetTotal', 'budgetUpdatedAt', 'budgetUpdatedBy', 'submitted', 'submittedAt', 'submittedBy', 'shortfallReason',
    'reviewStatus', 'reviewNote', 'reviewedAt', 'reviewedBy', 'createdAt', 'createdBy'],
  '파일': ['id', 'courseId', 'kind', 'name', 'size', 'mimeType', 'uploadedBy', 'uploadedAt'],
  '자료실': ['id', 'category', 'title', 'desc', 'fileName', 'size', 'mimeType', 'uploadedBy', 'uploadedAt'],
  '권한': ['email', 'role', 'name', 'grantedBy', 'grantedAt'],
  '우수사례': ['courseId', 'term', 'title', 'dept', 'professor', 'published'].concat(CASE_KEYS, ['updatedAt', 'updatedBy']),
  '로그': ['time', 'email', 'action', 'detail']
};

/* ───────────── 웹 앱 ───────────── */
function doGet() {
  const t = HtmlService.createTemplateFromFile('Index');
  t.boot = bootJson_();
  return t.evaluate()
    .setTitle('AiBL 관리 포털')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}
function include(name) {
  return HtmlService.createHtmlOutputFromFile(name).getContent();
}
// 화면 로직(ClientApp.gs 의 AIBL_CLIENT_APP_ 함수) 소스를 돌려줌. Index.html 이 받아서 실행합니다. (비밀 정보 없음)
function clientCode() {
  return '(' + AIBL_CLIENT_APP_.toString() + ')();';
}
// 첫 화면에 필요한 것(화면 코드·내 정보·공지)을 페이지와 함께 한 번에 보내 서버 왕복을 줄임
function bootJson_() {
  READ_ONLY = true;
  const boot = { code: clientCode() };
  try {
    const u = currentUser_();
    boot.me = API.me(u);
    try { boot.resources = API.resources(u); } catch (e) { /* 홈 공지는 생략 가능 */ }
  } catch (e) {
    boot.error = String((e && e.message) || e);
  }
  // <script> 안에 안전하게 넣기 위해 < 와 줄 구분 문자를 이스케이프
  return JSON.stringify(boot).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

/**
 * 최초 1회 편집기에서 실행: 데이터 시트·폴더를 만들고 실행한 사람을 최종관리자로 등록.
 * 여러 번 실행해도 안전합니다(이미 있으면 그대로 둠).
 */
function setup() {
  const props = PropertiesService.getScriptProperties();
  const rootId = CONFIG.ROOT_FOLDER_ID || props.getProperty('ROOT_FOLDER_ID');
  const root = rootId ? DriveApp.getFolderById(rootId) : DriveApp.createFolder('AiBL 포털');
  props.setProperty('ROOT_FOLDER_ID', root.getId());

  let ss;
  const ssId = props.getProperty('SPREADSHEET_ID');
  if (ssId) {
    ss = SpreadsheetApp.openById(ssId);
  } else {
    ss = SpreadsheetApp.create('AiBL 포털 데이터');
    DriveApp.getFileById(ss.getId()).moveTo(root);
    props.setProperty('SPREADSHEET_ID', ss.getId());
  }
  Object.keys(SCHEMA).forEach(function (name) {
    let s = ss.getSheetByName(name);
    if (!s) s = ss.insertSheet(name);
    const have = s.getLastColumn() ? s.getRange(1, 1, 1, s.getLastColumn()).getValues()[0].map(String) : [];
    const add = SCHEMA[name].filter(function (k) { return have.indexOf(k) < 0; });
    if (add.length) s.getRange(1, have.filter(String).length + 1, 1, add.length).setValues([add]);
    s.getRange(1, 1, 1, s.getLastColumn()).setFontWeight('bold').setBackground('#e8f0f9');
    s.setFrozenRows(1);
  });
  ['Sheet1', '시트1'].forEach(function (n) {
    const d = ss.getSheetByName(n);
    if (d && ss.getSheets().length > 1) ss.deleteSheet(d);
  });
  folder_(root, '자료실');
  folder_(root, '교과목');

  const me = String(Session.getEffectiveUser().getEmail()).toLowerCase();
  if (!rows_('권한').some(function (r) { return r.email.toLowerCase() === me && r.role === 'super'; })) {
    writeRow_('권한', { email: me, role: 'super', name: '', grantedBy: 'setup', grantedAt: now_() });
  }
  bumpCache_();
  Logger.log('완료\n데이터 시트: ' + ss.getUrl() + '\n파일 폴더: ' + root.getUrl() + '\n최종관리자: ' + me);
}

/* ───────────── 클라이언트 호출 창구 ───────────── */
// 화면에서는 google.script.run.api('동작', [인자...]) 로만 호출합니다. 결과는 JSON 문자열.
function api(action, args) {
  const fn = Object.prototype.hasOwnProperty.call(API, action) ? API[action] : null;
  if (typeof fn !== 'function') throw new Error('알 수 없는 요청입니다: ' + action);
  READ_ONLY = READ_ACTIONS.indexOf(action) >= 0;
  try {
    const user = currentUser_();
    const result = fn.apply(null, [user].concat(args || []));
    return JSON.stringify(result === undefined ? null : result);
  } finally {
    if (DIRTY) bumpCache_();   // 저장·삭제가 있었으면 캐시를 무효화
  }
}
// 데이터를 바꾸지 않는 요청: 시트 대신 캐시(최대 CACHE_SECONDS초)에서 읽을 수 있음
const READ_ACTIONS = ['me', 'resources', 'download', 'myCourses', 'course', 'cases', 'caseDetail', 'admin'];

const API = {
  me: function (u) {
    const all = courses_();
    const owned = all.filter(function (c) { return c.ownerEmail === u.email; });
    const delegated = all.filter(function (c) { return c.ownerEmail !== u.email && c.delegates.indexOf(u.email) >= 0; });
    return {
      email: u.email, isSuper: u.isSuper,
      role: u.isSuper ? '최종관리자' : owned.length ? '관리자' : delegated.length ? '담당자' : '열람',
      owned: owned, delegated: delegated, program: CONFIG.PROGRAM, domain: CONFIG.ALLOWED_DOMAIN
    };
  },

  /* 자료실 */
  resources: function () {
    return rows_('자료실').map(strip_).sort(byDesc_('uploadedAt'));
  },
  uploadResource: function (u, meta) {
    requireSuper_(u);
    if (RES_CATS.indexOf(meta.category) < 0) fail_('분류가 올바르지 않습니다.');
    if (!String(meta.title || '').trim()) fail_('제목을 입력해 주세요.');
    const file = saveBlob_(folder_(root_(), '자료실'), meta);
    writeRow_('자료실', {
      id: file.getId(), category: meta.category, title: clip_(meta.title, 200), desc: clip_(meta.desc, 500),
      fileName: file.getName(), size: file.getSize(), mimeType: file.getMimeType(), uploadedBy: u.email, uploadedAt: now_()
    });
    log_(u, 'uploadResource', meta.title);
    return true;
  },
  deleteResource: function (u, id) {
    requireSuper_(u);
    const r = rows_('자료실').filter(function (x) { return x.id === id; })[0];
    if (!r) fail_('자료를 찾을 수 없습니다.');
    trash_(id);
    deleteRow_('자료실', r._row);
    log_(u, 'deleteResource', r.title);
    return true;
  },

  /* 파일 내려받기: 시트에 등록된 파일만, 권한 확인 후 */
  download: function (u, id) {
    const res = rows_('자료실').filter(function (x) { return x.id === id; })[0];
    if (!res) {
      const f = rows_('파일').filter(function (x) { return x.id === id; })[0];
      if (!f) fail_('파일을 찾을 수 없습니다.');
      requireAct_(u, course_(f.courseId));
    }
    const file = DriveApp.getFileById(id);
    return { name: file.getName(), mimeType: file.getMimeType(), b64: Utilities.base64Encode(file.getBlob().getBytes()) };
  },

  /* 교과목 */
  myCourses: function (u) {
    const all = courses_();
    if (u.isSuper) return all;
    return all.filter(function (c) { return roleOn_(u, c); });
  },
  course: function (u, cid) {
    const c = course_(cid);
    const role = requireAct_(u, c);
    const files = rows_('파일').filter(function (f) { return f.courseId === cid; }).map(strip_).sort(byAsc_('uploadedAt'));
    const k = rows_('우수사례').filter(function (x) { return x.courseId === cid; })[0];
    return { course: c, role: role, files: files, caseDoc: k ? toCase_(k) : null };
  },
  uploadCourseFile: function (u, cid, meta) {
    const c = course_(cid);
    requireAct_(u, c);
    if (!KINDS[meta.kind]) fail_('서류 종류가 올바르지 않습니다.');
    if (meta.kind === 'application' && !u.isSuper) fail_('신청서는 본부(최종관리자)만 업로드할 수 있습니다.');
    if (!u.isSuper) requireEditable_(c);
    const dir = folder_(folder_(folder_(root_(), '교과목'), cid), KINDS[meta.kind]);
    const file = saveBlob_(dir, meta);
    writeRow_('파일', {
      id: file.getId(), courseId: cid, kind: meta.kind, name: file.getName(), size: file.getSize(),
      mimeType: file.getMimeType(), uploadedBy: u.email, uploadedAt: now_()
    });
    log_(u, 'upload', cid + ' ' + meta.kind + ' ' + file.getName());
    return file.getId();
  },
  deleteCourseFile: function (u, cid, fid) {
    const c = course_(cid);
    requireAct_(u, c);
    const f = rows_('파일').filter(function (x) { return x.id === fid && x.courseId === cid; })[0];
    if (!f) fail_('파일을 찾을 수 없습니다.');
    if (!u.isSuper) {
      if (f.kind === 'application') fail_('신청서는 본부만 삭제할 수 있습니다.');
      requireEditable_(c);
    }
    withLock_(function () {
      if (c.budgetItems.some(function (x) { return x.receiptFileId === fid; })) {
        c.budgetItems.forEach(function (x) { if (x.receiptFileId === fid) x.receiptFileId = ''; });
        saveCourse_(c);
      }
      trash_(fid);
      deleteRow_('파일', f._row);
    });
    log_(u, 'deleteFile', cid + ' ' + f.name);
    return true;
  },

  /* 집행 내역 */
  saveBudget: function (u, cid, items) {
    const c = course_(cid);
    requireAct_(u, c);
    if (!u.isSuper) requireEditable_(c);
    c.budgetItems = cleanItems_(cid, items);
    c.budgetUpdatedAt = now_(); c.budgetUpdatedBy = u.email;
    withLock_(function () { saveCourse_(c); });
    return c;
  },
  submit: function (u, cid, items, reason) {
    const c = course_(cid);
    requireAct_(u, c);
    if (LOCKED_REVIEW.indexOf(c.reviewStatus) >= 0) fail_('검토가 끝난 교과목입니다.');
    if (c.submitted) fail_('이미 제출했습니다.');
    c.budgetItems = cleanItems_(cid, items);
    const problems = checkSubmission_(c);
    if (problems.length) fail_('제출할 수 없습니다: ' + problems.join(' / '));
    const total = sum_(c.budgetItems), limit = CONFIG.PROGRAM.budgetLimit;
    reason = clip_(reason, 1000);
    if (total < limit && !reason) fail_('미집행 사유를 입력해 주세요.');
    c.shortfallReason = total < limit ? reason : '';
    c.budgetUpdatedAt = now_(); c.budgetUpdatedBy = u.email;
    c.submitted = true; c.submittedAt = now_(); c.submittedBy = u.email;
    if (c.reviewStatus === '보완요청') c.reviewStatus = '검토중';
    withLock_(function () { saveCourse_(c); });
    log_(u, 'submit', cid + ' ' + total);
    return true;
  },
  unsubmit: function (u, cid) {
    const c = course_(cid);
    requireAct_(u, c);
    if (LOCKED_REVIEW.indexOf(c.reviewStatus) >= 0) fail_('검토가 끝난 교과목은 제출을 취소할 수 없습니다.');
    c.submitted = false; c.submittedAt = ''; c.submittedBy = u.email;
    withLock_(function () { saveCourse_(c); });
    log_(u, 'unsubmit', cid);
    return true;
  },

  /* 담당자 지정: 교수자 본인 또는 최종관리자 */
  addDelegate: function (u, cid, email) {
    const c = course_(cid);
    if (!(u.isSuper || c.ownerEmail === u.email)) fail_('담당자는 교수자 본인 또는 최종관리자만 지정할 수 있습니다.');
    email = String(email || '').trim().toLowerCase();
    if (!isDomainEmail_(email)) fail_('@' + CONFIG.ALLOWED_DOMAIN + ' 주소를 입력해 주세요.');
    if (email === c.ownerEmail) fail_('교수자 본인은 지정할 필요가 없습니다.');
    if (c.delegates.indexOf(email) < 0) {
      if (c.delegates.length >= 20) fail_('담당자는 20명까지 지정할 수 있습니다.');
      c.delegates.push(email);
      withLock_(function () { saveCourse_(c); });
      log_(u, 'addDelegate', cid + ' ' + email);
    }
    return true;
  },
  removeDelegate: function (u, cid, email) {
    const c = course_(cid);
    if (!(u.isSuper || c.ownerEmail === u.email)) fail_('권한이 없습니다.');
    c.delegates = c.delegates.filter(function (e) { return e !== email; });
    withLock_(function () { saveCourse_(c); });
    log_(u, 'removeDelegate', cid + ' ' + email);
    return true;
  },

  /* 우수사례 */
  cases: function (u) {
    return rows_('우수사례').map(toCase_).filter(function (k) { return u.isSuper || k.published; });
  },
  caseDetail: function (u, cid) {
    const r = rows_('우수사례').filter(function (x) { return x.courseId === cid; })[0];
    if (!r) fail_('사례를 찾을 수 없습니다.');
    const k = toCase_(r);
    if (!k.published && !u.isSuper) requireAct_(u, course_(cid));
    return k;
  },
  saveCase: function (u, cid, fields) {
    const c = course_(cid);
    requireAct_(u, c);
    const old = rows_('우수사례').filter(function (x) { return x.courseId === cid; })[0];
    const row = {
      courseId: cid, term: c.term, title: c.title, dept: c.dept, professor: c.professor,
      published: old && old.published === 'Y' ? 'Y' : '', updatedAt: now_(), updatedBy: u.email
    };
    CASE_KEYS.forEach(function (k) { row[k] = clip_(fields && fields[k], 5000); });
    withLock_(function () { writeRow_('우수사례', row, old ? old._row : null); });
    return true;
  },
  setCasePublished: function (u, cid, published) {
    requireSuper_(u);
    const r = rows_('우수사례').filter(function (x) { return x.courseId === cid; })[0];
    if (!r) fail_('사례를 찾을 수 없습니다.');
    r.published = published ? 'Y' : '';
    withLock_(function () { writeRow_('우수사례', r, r._row); });
    log_(u, 'publishCase', cid + ' ' + r.published);
    return true;
  },

  /* 관리 (최종관리자) */
  admin: function (u) {
    requireSuper_(u);
    const counts = {};
    rows_('파일').forEach(function (f) {
      counts[f.courseId] = counts[f.courseId] || { application: 0, report: 0, receipt: 0, other: 0 };
      counts[f.courseId][f.kind] = (counts[f.courseId][f.kind] || 0) + 1;
    });
    let sheetUrl = '', folderUrl = '';
    try { sheetUrl = ss_().getUrl(); folderUrl = root_().getUrl(); } catch (e) { /* 표시만 생략 */ }
    return {
      courses: courses_(), counts: counts, sheetUrl: sheetUrl, folderUrl: folderUrl,
      roles: rows_('권한').filter(function (r) { return r.role === 'super'; }).map(strip_)
    };
  },
  upsertCourses: function (u, list) {
    requireSuper_(u);
    if (!Array.isArray(list) || !list.length) fail_('등록할 교과목이 없습니다.');
    // 교과목 구분 기준: 학기 + 수업번호 (같은 학수번호의 여러 분반은 수업번호로 구분)
    const seen = {};
    const clean = list.map(function (x) {
      const term = String(x.term || '').trim(), classNo = String(x.classNo || '').trim();
      const owner = String(x.ownerEmail || '').trim().toLowerCase();
      if (!term || !classNo) fail_('학기와 수업번호는 필수입니다.');
      if (!/^[\w.-]+$/.test(term + classNo)) fail_('학기·수업번호에는 영문·숫자·-·. 만 쓸 수 있습니다: ' + term + ' ' + classNo);
      if (!isDomainEmail_(owner)) fail_('교수 이메일이 @' + CONFIG.ALLOWED_DOMAIN + ' 주소가 아닙니다: ' + (owner || '(빈칸)'));
      if (seen[term + '_' + classNo]) fail_('같은 수업번호가 두 번 들어 있습니다: ' + classNo);
      seen[term + '_' + classNo] = true;
      return { id: term + '_' + classNo, term: term, courseNo: clip_(x.courseNo, 30), classNo: classNo,
        title: clip_(x.title, 100), dept: clip_(x.dept, 100), professor: clip_(x.professor, 50), ownerEmail: owner };
    });
    withLock_(function () {
      clean.forEach(function (x) {
        const ex = courses_().filter(function (c) { return c.term === x.term && c.classNo === x.classNo; })[0]
          || courses_().filter(function (c) { return c.id === x.id; })[0];
        if (ex) {
          ['courseNo', 'classNo', 'title', 'dept', 'professor', 'ownerEmail'].forEach(function (k) { ex[k] = x[k]; });
          saveCourse_(ex);
        } else {
          saveCourse_(Object.assign({
            delegates: [], budgetItems: [], submitted: false, reviewStatus: '', createdAt: now_(), createdBy: u.email
          }, x));
        }
      });
    });
    log_(u, 'upsertCourses', clean.map(function (x) { return x.id; }).join(','));
    return clean.length;
  },
  updateCourse: function (u, cid, info) {
    requireSuper_(u);
    const c = course_(cid);
    const owner = String(info.ownerEmail || '').trim().toLowerCase();
    if (!isDomainEmail_(owner)) fail_('교수 이메일은 @' + CONFIG.ALLOWED_DOMAIN + ' 주소여야 합니다.');
    const classNo = String(info.classNo === undefined ? c.classNo : info.classNo).trim();
    if (!classNo || !/^[\w.-]+$/.test(classNo)) fail_('수업번호를 확인해 주세요. (영문·숫자·-·. 만 가능)');
    if (courses_().some(function (x) { return x.id !== c.id && x.term === c.term && x.classNo === classNo; })) {
      fail_('같은 학기에 수업번호 ' + classNo + ' 교과목이 이미 있습니다.');
    }
    c.courseNo = clip_(info.courseNo === undefined ? c.courseNo : info.courseNo, 30); c.classNo = classNo;
    c.title = clip_(info.title, 100); c.dept = clip_(info.dept, 100); c.professor = clip_(info.professor, 50); c.ownerEmail = owner;
    withLock_(function () { saveCourse_(c); });
    log_(u, 'updateCourse', cid);
    return true;
  },
  deleteCourse: function (u, cid) {
    requireSuper_(u);
    const c = course_(cid);
    if (rows_('파일').some(function (f) { return f.courseId === cid; })) fail_('업로드된 파일이 있는 교과목은 삭제할 수 없습니다. 파일을 먼저 삭제해 주세요.');
    withLock_(function () { deleteRow_('교과목', c._row); });
    log_(u, 'deleteCourse', cid);
    return true;
  },
  review: function (u, cid, status, note) {
    requireSuper_(u);
    if (REVIEW.indexOf(status) < 0) fail_('검토 상태가 올바르지 않습니다.');
    const c = course_(cid);
    c.reviewStatus = status; c.reviewNote = clip_(note, 1000); c.reviewedAt = now_(); c.reviewedBy = u.email;
    if (status === '보완요청') c.submitted = false;
    withLock_(function () { saveCourse_(c); });
    log_(u, 'review', cid + ' ' + status);
    return true;
  },
  addSuper: function (u, email, name) {
    requireSuper_(u);
    email = String(email || '').trim().toLowerCase();
    if (!isDomainEmail_(email)) fail_('@' + CONFIG.ALLOWED_DOMAIN + ' 주소를 입력해 주세요.');
    withLock_(function () {
      const ex = rows_('권한').filter(function (r) { return r.email.toLowerCase() === email; })[0];
      writeRow_('권한', { email: email, role: 'super', name: clip_(name, 50), grantedBy: u.email, grantedAt: now_() }, ex ? ex._row : null);
    });
    log_(u, 'addSuper', email);
    return true;
  },
  removeSuper: function (u, email) {
    requireSuper_(u);
    if (String(email).toLowerCase() === u.email) fail_('본인 권한은 해제할 수 없습니다.');
    const r = rows_('권한').filter(function (x) { return x.email.toLowerCase() === String(email).toLowerCase(); })[0];
    if (!r) fail_('등록되지 않은 계정입니다.');
    withLock_(function () { deleteRow_('권한', r._row); });
    log_(u, 'removeSuper', email);
    return true;
  }
};

/* ───────────── 권한 판정 ───────────── */
function currentUser_() {
  const email = String(Session.getActiveUser().getEmail() || '').trim().toLowerCase();
  if (!email) fail_('로그인 정보를 확인할 수 없습니다. 한양 구글 계정으로 로그인한 브라우저에서 열어 주세요.');
  if (!isDomainEmail_(email)) fail_(CONFIG.ALLOWED_DOMAIN + ' 계정으로만 이용할 수 있습니다.');
  const isSuper = rows_('권한').some(function (r) { return r.email.toLowerCase() === email && r.role === 'super'; });
  return { email: email, isSuper: isSuper };
}
function roleOn_(u, c) {
  if (u.isSuper) return 'super';
  if (c.ownerEmail === u.email) return 'owner';
  if (c.delegates.indexOf(u.email) >= 0) return 'delegate';
  return '';
}
function requireAct_(u, c) {
  const r = roleOn_(u, c);
  if (!r) fail_('이 교과목에 대한 권한이 없습니다.');
  return r;
}
function requireSuper_(u) { if (!u.isSuper) fail_('최종관리자만 할 수 있습니다.'); }
function requireEditable_(c) {
  if (LOCKED_REVIEW.indexOf(c.reviewStatus) >= 0) fail_('검토가 끝난 교과목은 수정할 수 없습니다.');
  if (c.submitted) fail_('제출 완료 상태입니다. 수정하려면 먼저 ‘제출 취소’를 눌러 주세요.');
}
function isDomainEmail_(e) {
  return new RegExp('^[^@\\s]+@' + CONFIG.ALLOWED_DOMAIN.replace(/\./g, '\\.') + '$').test(String(e || ''));
}

/* ───────────── 교과목·집행 내역 ───────────── */
function courses_() { return rows_('교과목').map(toCourse_); }
function course_(cid) {
  const c = courses_().filter(function (x) { return x.id === String(cid); })[0];
  if (!c) fail_('교과목을 찾을 수 없습니다.');
  return c;
}
function toCourse_(r) {
  return {
    _row: r._row, id: r.id, term: r.term, courseNo: r.courseNo, classNo: r.classNo, title: r.title, dept: r.dept, professor: r.professor,
    ownerEmail: r.ownerEmail.toLowerCase(),
    delegates: r.delegates ? r.delegates.split(',').map(function (s) { return s.trim().toLowerCase(); }).filter(String) : [],
    budgetItems: parseJson_(r.budgetItems, []),
    budgetUpdatedAt: r.budgetUpdatedAt, budgetUpdatedBy: r.budgetUpdatedBy,
    submitted: r.submitted === 'Y', submittedAt: r.submittedAt, submittedBy: r.submittedBy, shortfallReason: r.shortfallReason,
    reviewStatus: r.reviewStatus, reviewNote: r.reviewNote, reviewedAt: r.reviewedAt, reviewedBy: r.reviewedBy,
    createdAt: r.createdAt, createdBy: r.createdBy
  };
}
function saveCourse_(c) {
  const row = Object.assign({}, c, {
    delegates: c.delegates.join(','),
    budgetItems: JSON.stringify(c.budgetItems || []),
    budgetTotal: sum_(c.budgetItems || []),
    submitted: c.submitted ? 'Y' : ''
  });
  writeRow_('교과목', row, c._row || null);
}
function cleanItems_(cid, items) {
  if (!Array.isArray(items)) items = [];
  if (items.length > 200) fail_('집행 내역은 200건까지 입력할 수 있습니다.');
  const receipts = rows_('파일').filter(function (f) { return f.courseId === cid && f.kind === 'receipt'; }).map(function (f) { return f.id; });
  return items.map(function (x) {
    return {
      id: clip_(x.id, 20) || Utilities.getUuid().slice(0, 8),
      date: /^\d{4}-\d{2}-\d{2}$/.test(String(x.date || '')) ? String(x.date) : '',
      item: clip_(x.item, 200), vendor: clip_(x.vendor, 100),
      amount: Math.max(0, Math.min(100000000, Math.round(Number(String(x.amount || 0).replace(/[^\d]/g, '')) || 0))),
      receiptFileId: receipts.indexOf(x.receiptFileId) >= 0 ? x.receiptFileId : ''
    };
  });
}
function checkSubmission_(c) {
  const out = [];
  const files = rows_('파일').filter(function (f) { return f.courseId === c.id; });
  if (!files.some(function (f) { return f.kind === 'report'; })) out.push('결과보고서 미업로드');
  if (!c.budgetItems.length) out.push('집행 내역 없음');
  if (c.budgetItems.some(function (x) { return !x.date || !x.item || !x.amount; })) out.push('사용일·내역·금액이 빈 항목 있음');
  if (c.budgetItems.some(function (x) { return !x.receiptFileId; })) out.push('영수증 미첨부 항목 있음');
  if (sum_(c.budgetItems) > CONFIG.PROGRAM.budgetLimit) out.push('지원금 초과');
  return out;
}
function sum_(items) { return items.reduce(function (s, x) { return s + (Number(x.amount) || 0); }, 0); }
function toCase_(r) {
  const k = { courseId: r.courseId, term: r.term, title: r.title, dept: r.dept, professor: r.professor,
    published: r.published === 'Y', updatedAt: r.updatedAt, updatedBy: r.updatedBy };
  CASE_KEYS.forEach(function (key) { k[key] = r[key]; });
  return k;
}

/* ───────────── 드라이브 ───────────── */
function root_() {
  const id = CONFIG.ROOT_FOLDER_ID || PropertiesService.getScriptProperties().getProperty('ROOT_FOLDER_ID');
  if (!id) fail_('초기 설정이 필요합니다. 편집기에서 setup 함수를 먼저 실행해 주세요.');
  return DriveApp.getFolderById(id);
}
function folder_(parent, name) {
  const it = parent.getFoldersByName(name);
  return it.hasNext() ? it.next() : parent.createFolder(name);
}
function saveBlob_(dir, meta) {
  const name = String(meta.name || 'file').replace(/[\\/\u0000-\u001f]/g, '_').slice(-150);
  const bytes = Utilities.base64Decode(String(meta.b64 || ''));
  if (!bytes.length) fail_('빈 파일입니다.');
  if (bytes.length > CONFIG.PROGRAM.maxFileMB * 1024 * 1024) fail_('파일은 ' + CONFIG.PROGRAM.maxFileMB + 'MB 이하만 올릴 수 있습니다.');
  return dir.createFile(Utilities.newBlob(bytes, meta.mimeType || 'application/octet-stream', name));
}
function trash_(id) {
  try { DriveApp.getFileById(id).setTrashed(true); } catch (e) { /* 이미 없는 파일 */ }
}

/* ───────────── 시트 ───────────── */
let SS_CACHE = null;
const ROW_CACHE = {};
// 캐시: 조회 요청은 스프레드시트를 열지 않고 CacheService 에서 읽음.
// 앱에서 저장·삭제하면 즉시 무효화되고, 시트를 직접 고친 경우에는 최대 CACHE_SECONDS 뒤 반영됨.
const CACHE_SECONDS = 300;
let READ_ONLY = false, DIRTY = false, CACHE_GEN = null;
function cache_() { try { return CacheService.getScriptCache(); } catch (e) { return null; } }
function cacheGen_() {
  if (CACHE_GEN) return CACHE_GEN;
  const c = cache_();
  CACHE_GEN = (c && c.get('gen')) || '';
  if (!CACHE_GEN) { CACHE_GEN = Utilities.getUuid(); if (c) c.put('gen', CACHE_GEN, 21600); }
  return CACHE_GEN;
}
function bumpCache_() {
  DIRTY = false;
  try { SpreadsheetApp.flush(); } catch (e) { /* 무시 */ }
  CACHE_GEN = Utilities.getUuid();
  const c = cache_();
  if (c) c.put('gen', CACHE_GEN, 21600);
}
function ss_() {
  if (SS_CACHE) return SS_CACHE;
  const id = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
  if (!id) fail_('초기 설정이 필요합니다. 편집기에서 setup 함수를 먼저 실행해 주세요.');
  SS_CACHE = SpreadsheetApp.openById(id);
  return SS_CACHE;
}
function sheet_(name) {
  const s = ss_().getSheetByName(name);
  if (!s) fail_("'" + name + "' 시트가 없습니다. setup 함수를 다시 실행해 주세요.");
  return s;
}
// 새 버전에서 열이 추가된 경우 머리글을 자동으로 보충 (setup 재실행 불필요)
function ensureHeader_(s, name, have) {
  const add = SCHEMA[name].filter(function (k) { return have.indexOf(k) < 0; });
  if (!add.length) return have;
  const n = have.filter(String).length ? have.length : 0;
  s.getRange(1, n + 1, 1, add.length).setValues([add]).setFontWeight('bold');
  return have.slice(0, n).concat(add);
}
function header_(s, name) {
  const have = s.getLastColumn() ? s.getRange(1, 1, 1, s.getLastColumn()).getValues()[0].map(String) : [];
  return ensureHeader_(s, name, have);
}
function rows_(name) {
  if (ROW_CACHE[name]) return ROW_CACHE[name];
  const key = READ_ONLY ? 'rows:' + cacheGen_() + ':' + name : '';
  if (key) {
    const hit = cache_() && cache_().get(key);
    if (hit) { ROW_CACHE[name] = JSON.parse(hit); return ROW_CACHE[name]; }
  }
  const s = sheet_(name);
  const values = s.getDataRange().getValues();
  const head = values.shift().map(String);
  ensureHeader_(s, name, head);
  const out = [];
  values.forEach(function (r, i) {
    if (r.every(function (v) { return v === '' || v === null; })) return;
    const o = { _row: i + 2 };
    head.forEach(function (k, j) { if (k) o[k] = cell_(r[j]); });
    SCHEMA[name].forEach(function (k) { if (o[k] === undefined) o[k] = ''; });
    out.push(o);
  });
  ROW_CACHE[name] = out;
  if (key) { try { cache_().put(key, JSON.stringify(out), CACHE_SECONDS); } catch (e) { /* 100KB 초과 등은 캐시 생략 */ } }
  return out;
}
function cell_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, 'Asia/Seoul', 'yyyy-MM-dd HH:mm:ss');
  return v === null || v === undefined ? '' : String(v);
}
function writeRow_(name, obj, rowNum) {
  const s = sheet_(name);
  const head = header_(s, name);
  const vals = head.map(function (k) { return obj[k] === undefined || obj[k] === null ? '' : String(obj[k]); });
  const r = rowNum || s.getLastRow() + 1;
  const range = s.getRange(r, 1, 1, head.length);
  range.setNumberFormat('@');   // 학수번호·날짜가 숫자/날짜로 바뀌지 않도록 텍스트로 저장
  range.setValues([vals]);
  delete ROW_CACHE[name];
  if (name !== '로그') DIRTY = true;
}
function deleteRow_(name, rowNum) {
  sheet_(name).deleteRow(rowNum);
  delete ROW_CACHE[name];
  DIRTY = true;
}
function withLock_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { return fn(); } finally { lock.releaseLock(); }
}
function log_(u, action, detail) {
  try { writeRow_('로그', { time: now_(), email: u.email, action: action, detail: clip_(detail, 500) }); } catch (e) { /* 로그 실패는 무시 */ }
}

/* ───────────── 기타 ───────────── */
function fail_(msg) { throw new Error(msg); }
function now_() { return Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd HH:mm:ss'); }
function clip_(s, n) { return String(s === undefined || s === null ? '' : s).trim().slice(0, n); }
function parseJson_(s, d) { try { return s ? JSON.parse(s) : d; } catch (e) { return d; } }
function strip_(r) { const o = Object.assign({}, r); delete o._row; return o; }
function byDesc_(k) { return function (a, b) { return String(b[k]).localeCompare(String(a[k])); }; }
function byAsc_(k) { return function (a, b) { return String(a[k]).localeCompare(String(b[k])); }; }
