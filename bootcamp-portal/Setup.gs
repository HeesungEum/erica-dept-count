/**
 * 최초 1회: Apps Script 편집기에서 setup 함수를 선택하고 [실행]
 *  1) 구글 드라이브에 포털 루트 폴더와 하위 폴더 생성
 *     (스크립트 속성 ROOT_FOLDER_ID 를 미리 넣어두면 그 폴더(공유 드라이브 가능)를 루트로 사용)
 *  2) 데이터베이스 스프레드시트 생성 후 루트 폴더로 이동
 *  3) 추진 개요·TF 회의자료·사업계획서 양식에서 정리한 초기 데이터 입력
 *  4) 실행한 계정을 관리자(ADMIN_EMAILS)로 등록
 * 이미 설정되어 있으면 빠진 시트·폴더만 보충하고 데이터는 건드리지 않습니다.
 */
function setup() {
  var props = PropertiesService.getScriptProperties();
  var me = Session.getEffectiveUser().getEmail();

  // 1) 폴더
  var root;
  var rootId = props.getProperty('ROOT_FOLDER_ID');
  if (rootId) {
    root = DriveApp.getFolderById(rootId);
  } else {
    root = DriveApp.createFolder('2027 문제해결형 부트캠프 사업신청서 작성 포털');
    props.setProperty('ROOT_FOLDER_ID', root.getId());
  }
  var resFolder = childFolder_(root, '01_자료실(공고·양식·가이드라인)');
  var subFolder = childFolder_(root, '02_부서별 제출');
  var mergeFolder = childFolder_(root, '03_취합·편집본');
  var evFolder = childFolder_(root, '04_증빙자료(챕터별)');

  // 2) 스프레드시트
  var ssId = props.getProperty('SPREADSHEET_ID');
  var spreadsheet;
  var fresh = false;
  if (ssId) {
    spreadsheet = SpreadsheetApp.openById(ssId);
  } else {
    spreadsheet = SpreadsheetApp.create('부트캠프 신청서 작성 포털 DB');
    props.setProperty('SPREADSHEET_ID', spreadsheet.getId());
    DriveApp.getFileById(spreadsheet.getId()).moveTo(root);
    fresh = true;
  }
  Db.setSpreadsheet(spreadsheet);
  Object.keys(SCHEMA).forEach(function (t) {
    if (!spreadsheet.getSheetByName(SCHEMA[t].sheet) || fresh) Db.ensureSheet(spreadsheet, t);
    else Db.ensureColumns(spreadsheet, t);
  });
  addMissingItems_();
  migrateNoCollab_(spreadsheet, props);
  migrateCollabTable_(spreadsheet, props);
  migrateSchedule_(spreadsheet, props);
  if (fresh) {
    var def = spreadsheet.getSheetByName('Sheet1') || spreadsheet.getSheetByName('시트1');
    if (def) spreadsheet.deleteSheet(def);
  }

  // 3) 설정
  var cfg = {
    PORTAL_TITLE: ['문제해결형 부트캠프 사업신청서 작성 포털', '상단 제목'],
    ADMIN_EMAILS: [me, '관리자(집필·행정 주관) 이메일, 쉼표로 구분'],
    ALLOWED_DOMAIN: [String(me).split('@')[1] || '', '이 도메인 계정만 제출 가능 (비우면 제한 없음)'],
    SUBMIT_POLICY: ['tf', 'domain = 도메인 계정 누구나 제출 / tf = TF명단에 이메일이 등록된 부서원과 관리자만 제출'],
    DRAFT_DEADLINE: ['2026-12-23', 'TF 부서별 초안 제출 마감일'],
    FINAL_DEADLINE: ['2027-01-11', '본신청 마감일'],
    PAGE_LIMIT: ['200', '본문 쪽수 제한'],
    MAX_UPLOAD_MB: ['40', '1회 업로드 최대 용량(MB). Apps Script 한도 50MB 이하로 유지'],
    NOTICE: ['작성양식의 서식을 유지한 상태에서 작성하고, 표·도식 디자인 없이 제출해 주세요. (추후 일괄 편집)', '대시보드 공지'],
    ROOT_FOLDER_ID: [root.getId(), '포털 루트 폴더'],
    RESOURCE_FOLDER_ID: [resFolder.getId(), '자료실 업로드 폴더'],
    SUBMIT_FOLDER_ID: [subFolder.getId(), '부서별 제출 상위 폴더 (하위에 부서명 폴더 자동 생성)'],
    MERGE_FOLDER_ID: [mergeFolder.getId(), '취합·편집본 폴더'],
    EVIDENCE_FOLDER_ID: [evFolder.getId(), '증빙자료 상위 폴더 (하위에 챕터별 폴더)'],
    EVIDENCE_EMAILS: ['', '증빙총괄담당자 이메일(쉼표 구분). 전체 조회·내려받기만 가능, 관리 권한 없음']
  };
  var existing = {};
  Db.all('config').forEach(function (r) { existing[r.key] = true; });
  var cfgRows = [];
  Object.keys(cfg).forEach(function (k) {
    if (!existing[k]) cfgRows.push({ key: k, value: cfg[k][0], note: cfg[k][1] });
  });
  Db.insertMany('config', cfgRows);

  // 4) 초기 데이터 (빈 시트에만)
  if (!Db.all('depts').length) seedDepts_(subFolder);
  if (!Db.all('tf').length) seedTf_(me);
  if (!Db.all('items').length) seedItems_(me);
  if (!Db.all('profs').length) seedProfs_();
  if (!Db.all('resources').length) seedResources_(me);
  if (!Db.all('schedule').length) {
    Db.insertMany('schedule', SEED.SCHEDULE.map(function (s) {
      return { start: s[0], end: s[1], title: s[2], type: s[3], note: s[4], id: newId_('S') };
    }));
  }

  // 보기 좋게
  var ptSheet = spreadsheet.getSheetByName(SCHEMA.points.sheet);
  if (ptSheet) ptSheet.setColumnWidth(4, 520);
  var itSheet = spreadsheet.getSheetByName(SCHEMA.items.sheet);
  if (itSheet) itSheet.setColumnWidth(3, 360);

  // 증빙자료 챕터별 폴더 구조를 미리 만들어 둠
  chapterList_().forEach(function (ch, i) { childFolder_(evFolder, chapterFolderName_(ch, i)); });

  invalidateSnapshot_();
  Logger.log('완료. 스프레드시트: ' + spreadsheet.getUrl());
  Logger.log('드라이브 루트: ' + root.getUrl());
  Logger.log('다음 단계: [배포] > [새 배포] > 웹 앱 (실행: 나, 액세스: 도메인 내 모든 사용자)');
}

function childFolder_(parent, name) {
  var it = parent.getFoldersByName(name);
  return it.hasNext() ? it.next() : parent.createFolder(name);
}

function seedDepts_(subFolder) {
  Db.insertMany('depts', SEED.DEPTS.map(function (d, i) {
    return { id: d[0], name: d[1], short: d[2], type: d[3], order: (i + 1) * 10, active: 'Y', folderId: '', note: d[4] };
  }));
}

function seedTf_(me) {
  var at = nowStr_();
  Db.insertMany('tf', SEED.TF.map(function (t, i) {
    return {
      id: 'TF' + ('0' + (i + 1)).slice(-2), deptId: t[0], position: t[1], name: t[2], role: t[3],
      email: '', phone: '', duty: t[4], status: '활성', createdBy: 'setup', createdAt: at,
      note: t[2] === '미정' ? '부서 지정 필요 (변경 기한 12.23)' : ''
    };
  }));
}

var ROLE_CODE_ = { '주': '주관', '협': '협조', '자': '자료제공' };
// 2차 개편: 역할은 '주관'과 '협조'만 사용하고, 협조는 주관 부서가 작성 중 직접 요청한다.
// 따라서 초기 데이터에는 주관 배정만 넣는다.

function parseAssign_(spec) {
  if (!spec) return [];
  return spec.split(',').filter(function (tok) { return /:주[+*]?\s*$/.test(tok.trim()); }).map(function (tok) {
    tok = tok.trim();
    var flag = '';
    var last = tok.slice(-1);
    if (last === '+' || last === '*') { flag = last; tok = tok.slice(0, -1); }
    var parts = tok.split(':');
    return {
      deptId: parts[0], role: ROLE_CODE_[parts[1]] || parts[1],
      basis: flag === '+' ? '작성방법 검토(추가)' : flag === '*' ? 'TF 회의자료(12.17)' : '추진 개요(12.14)',
      state: flag === '+' ? '제안' : '확정'
    };
  });
}

/** 시드에 새로 추가된 작성항목(예: 0-3, 0-4)을 기존 시트에도 보충. 이미 있는 항목은 건드리지 않음 */
function addMissingItems_() {
  var items = Db.all('items');
  if (!items.length) return;            // 빈 시트는 seedItems_가 처리
  var have = {}; items.forEach(function (i) { have[i.id] = i; });
  var at = nowStr_(), newItems = [], newPoints = [], newAssigns = [];
  var prevOrder = 0;
  SEED.ITEMS.forEach(function (it) {
    var id = it[0];
    if (have[id]) { prevOrder = Number(have[id].order) || prevOrder; return; }
    prevOrder += 1;                      // 직전 항목 바로 뒤(다음 항목 번호보다 작게)
    newItems.push({ id: id, chapter: it[1], title: it[2], pages: it[3], kind: it[4], order: prevOrder, due: '2026-12-23', note: it[6] });
    parseAssign_(it[5]).forEach(function (a) {
      newAssigns.push({ id: newId_('A'), itemId: id, pointId: '', deptId: a.deptId, role: a.role, basis: a.basis, state: a.state, note: '', updatedBy: 'setup', updatedAt: at });
    });
    it[7].forEach(function (p, j) {
      var pid = id + '#' + (j + 1);
      newPoints.push({ id: pid, itemId: id, no: p[0], text: p[1], order: j + 1 });
      parseAssign_(p[2]).forEach(function (a) {
        newAssigns.push({ id: newId_('A'), itemId: id, pointId: pid, deptId: a.deptId, role: a.role, basis: a.basis, state: a.state, note: '', updatedBy: 'setup', updatedAt: at });
      });
    });
  });
  if (newItems.length) {
    Db.insertMany('items', newItems); Db.insertMany('points', newPoints); Db.insertMany('assigns', newAssigns);
    Logger.log('작성항목 ' + newItems.map(function (x) { return x.id; }).join(', ') + ' 추가');
  }
}

/** 1회만: 이전에 넣어 둔 협조·자료요청 배정을 모두 삭제(주관만 남김) */
function migrateNoCollab_(spreadsheet, props) {
  if (props.getProperty('MIG_NO_COLLAB')) return;
  var sh = spreadsheet.getSheetByName(SCHEMA.assigns.sheet);
  if (sh && sh.getLastRow() > 1) {
    var vals = sh.getDataRange().getValues();
    var ri = vals[0].indexOf('역할');
    if (ri >= 0) {
      var keep = vals.slice(1).filter(function (r) { return String(r[ri]) === '주관'; });
      sh.getRange(2, 1, sh.getLastRow() - 1, vals[0].length).clearContent();
      if (keep.length) sh.getRange(2, 1, keep.length, vals[0].length).setValues(keep);
      Logger.log('협조·자료 배정 ' + (vals.length - 1 - keep.length) + '건 삭제');
    }
  }
  props.setProperty('MIG_NO_COLLAB', '1');
  props.setProperty('MIG_COLLAB_TABLE', '1');   // 협조 배정을 모두 지웠으므로 옮길 것이 없음
}

/** 1회만: 예전에 '배정'에 협조로 저장되던 요청을 '협조요청' 표로 옮기고 배정에서는 삭제 */
function migrateCollabTable_(spreadsheet, props) {
  if (props.getProperty('MIG_COLLAB_TABLE')) return;
  var sh = spreadsheet.getSheetByName(SCHEMA.assigns.sheet);
  if (sh && sh.getLastRow() > 1) {
    var vals = sh.getDataRange().getValues();
    var H = vals[0], ix = function (n) { return H.indexOf(n); };
    var ri = ix('역할');
    if (ri >= 0) {
      var keep = [], moved = [];
      vals.slice(1).forEach(function (r) {
        if (String(r[ri]) !== '협조') { keep.push(r); return; }
        if (ix('협조요청내용') >= 0 && r[ix('협조요청내용')]) {
          moved.push({ id: newId_('C'), itemId: r[ix('항목ID')], pointId: r[ix('요소ID')], fromDept: r[ix('요청부서ID')], toDept: r[ix('부서ID')],
            message: r[ix('협조요청내용')], due: r[ix('회신기한')], files: '', reqBy: r[ix('요청자')], reqAt: r[ix('요청일시')], mailed: r[ix('메일발송')] });
        }
      });
      if (keep.length !== vals.length - 1) {
        sh.getRange(2, 1, sh.getLastRow() - 1, H.length).clearContent();
        if (keep.length) sh.getRange(2, 1, keep.length, H.length).setValues(keep);
        if (moved.length) Db.insertMany('collabs', moved);
        Logger.log('협조 배정 ' + (vals.length - 1 - keep.length) + '건을 협조요청 표로 이동/정리');
      }
    }
  }
  props.setProperty('MIG_COLLAB_TABLE', '1');
}

function seedItems_(me) {
  var at = nowStr_();
  var items = [], points = [], assigns = [];
  var aSeq = 0;
  SEED.ITEMS.forEach(function (it, i) {
    var id = it[0];
    items.push({ id: id, chapter: it[1], title: it[2], pages: it[3], kind: it[4], order: (i + 1) * 10, due: '2026-12-23', note: it[6] });
    parseAssign_(it[5]).forEach(function (a) {
      assigns.push({ id: 'A' + (++aSeq), itemId: id, pointId: '', deptId: a.deptId, role: a.role,
        basis: a.basis, state: a.state, note: '', updatedBy: 'setup', updatedAt: at });
    });
    it[7].forEach(function (p, j) {
      var pid = id + '#' + (j + 1);
      points.push({ id: pid, itemId: id, no: p[0], text: p[1], order: j + 1 });
      parseAssign_(p[2]).forEach(function (a) {
        assigns.push({ id: 'A' + (++aSeq), itemId: id, pointId: pid, deptId: a.deptId, role: a.role,
          basis: a.basis, state: a.state, note: '', updatedBy: 'setup', updatedAt: at });
      });
    });
  });
  Db.insertMany('items', items);
  Db.insertMany('points', points);
  Db.insertMany('assigns', assigns);
}

function seedProfs_() {
  Db.insertMany('profs', SEED.PROFESSORS.map(function (p, i) {
    return { id: 'P' + ('0' + (i + 1)).slice(-2), no: i + 1, name: p[0], college: p[1], dept: p[2],
      field: '', role: '참여교수(지도교수)', email: '', status: '참여', note: '12.17 가안' };
  }));
}

function seedResources_(me) {
  var at = nowStr_();
  Db.insertMany('resources', SEED.RESOURCES.map(function (r, i) {
    return { id: 'R' + (i + 1), category: r[0], title: r[1], desc: r[2], url: '', fileId: '',
      order: (i + 1) * 10, createdBy: 'setup', createdAt: at };
  }));
}


/** 일정 시트: 행마다 ID를 채우고, TF 참여자 변경 기한을 12/18 → 12/23으로 한 번 변경 */
function migrateSchedule_(spreadsheet, props) {
  var sh = spreadsheet.getSheetByName(SCHEMA.schedule.sheet);
  if (!sh || sh.getLastRow() < 2) return;
  var width = sh.getLastColumn();
  var header = sh.getRange(1, 1, 1, width).getValues()[0];
  var col = function (name) { return header.indexOf(name); };
  var iId = col('ID'), iStart = col('시작일'), iTitle = col('제목');
  if (iId < 0 || iStart < 0 || iTitle < 0) return;
  var rng = sh.getRange(2, 1, sh.getLastRow() - 1, width);
  var vals = rng.getValues(), changed = false;
  var doMove = !props.getProperty('MIG_TF_DEADLINE_1223');
  vals.forEach(function (r) {
    if (!r[iId] && (r[iTitle] || r[iStart])) { r[iId] = newId_('S'); changed = true; }
    if (doMove && String(r[iTitle]) === 'TF 참여자 변경 기한') {
      var d = r[iStart] instanceof Date ? Utilities.formatDate(r[iStart], 'Asia/Seoul', 'yyyy-MM-dd') : String(r[iStart]).slice(0, 10);
      if (d === '2026-12-18') { r[iStart] = '2026-12-23'; changed = true; }
    }
  });
  if (changed) rng.setValues(vals);
  props.setProperty('MIG_TF_DEADLINE_1223', '1');
  Db.clearMemo();
}
