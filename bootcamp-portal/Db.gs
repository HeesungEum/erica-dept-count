/**
 * 시트 = 테이블. 1행은 헤더, 2행부터 데이터.
 * 헤더 이름(한글)과 객체 키(영문)를 SCHEMA로 매핑합니다.
 * 시트에서 직접 수정해도 되도록 헤더 순서는 자유롭게 바꿀 수 있습니다(이름으로 찾음).
 */

var SCHEMA = {
  config: {
    sheet: '설정',
    cols: [['key', '키'], ['value', '값'], ['note', '설명']]
  },
  depts: {
    sheet: '부서',
    cols: [['id', '부서ID'], ['name', '부서명'], ['short', '약칭'], ['type', '구분'], ['order', '정렬'],
           ['active', '활성'], ['folderId', '드라이브폴더ID'], ['note', '비고']]
  },
  tf: {
    sheet: 'TF명단',
    cols: [['id', 'ID'], ['deptId', '부서ID'], ['position', '직책(직위)'], ['name', '성명'], ['role', 'TF역할'],
           ['email', '이메일'], ['phone', '연락처'], ['duty', '담당업무'], ['status', '상태'],
           ['createdBy', '등록자'], ['createdAt', '등록일시'], ['note', '비고']]
  },
  items: {
    sheet: '작성항목',
    cols: [['id', '항목ID'], ['chapter', '장'], ['title', '항목명'], ['pages', '배정쪽수'], ['kind', '분류'],
           ['order', '정렬'], ['due', '마감일'], ['note', '비고']]
  },
  points: {
    sheet: '작성요소',
    textCols: ['no'], // '1-1' 같은 값이 날짜로 바뀌지 않도록 텍스트 서식
    cols: [['id', '요소ID'], ['itemId', '항목ID'], ['no', '번호'], ['text', '작성방법 내용'], ['order', '정렬']]
  },
  assigns: {
    sheet: '배정',
    cols: [['id', '배정ID'], ['itemId', '항목ID'], ['pointId', '요소ID'], ['deptId', '부서ID'], ['role', '역할'],
           ['basis', '근거'], ['state', '확정여부'], ['note', '비고'], ['updatedBy', '수정자'], ['updatedAt', '수정일시']]
  },
  collabs: {
    sheet: '협조요청',
    cols: [['id', '요청ID'], ['itemId', '항목ID'], ['pointId', '요소ID'], ['fromDept', '요청부서ID'], ['toDept', '협조부서ID'],
           ['message', '요청내용'], ['due', '회신기한'], ['files', '첨부파일'], ['reqBy', '요청자'], ['reqAt', '요청일시'], ['mailed', '메일발송']]
  },
  evi: {
    sheet: '증빙자료',
    cols: [['id', '증빙ID'], ['at', '등록일시'], ['chapter', '챕터'], ['itemId', '항목ID'], ['deptId', '부서ID'], ['title', '증빙내용'],
           ['name', '등록자'], ['email', '등록자이메일'], ['fileName', '파일명'], ['fileId', '파일ID'], ['url', '파일URL'],
           ['memo', '메모'], ['status', '상태']]
  },
  subs: {
    sheet: '제출',
    cols: [['id', '제출ID'], ['at', '제출일시'], ['itemId', '항목ID'], ['pointIds', '요소ID'], ['deptId', '부서ID'],
           ['name', '제출자'], ['email', '제출자이메일'], ['version', '버전'], ['fileName', '파일명'],
           ['fileId', '파일ID'], ['url', '파일URL'], ['memo', '메모'], ['status', '상태'],
           ['review', '검토의견'], ['reviewer', '검토자'], ['reviewedAt', '검토일시']]
  },
  profs: {
    sheet: '참여교수',
    cols: [['id', 'ID'], ['no', '연번'], ['name', '성명'], ['college', '단과대학'], ['dept', '학과·학부'],
           ['field', '전공계열'], ['role', '참여역할'], ['email', '이메일'], ['status', '상태'], ['note', '비고'],
           ['updatedAt', '최근변경일시'], ['updatedBy', '최근변경자']]
  },
  profHist: {
    sheet: '참여교수이력',
    cols: [['id', '이력ID'], ['at', '변경일시'], ['profId', '교수ID'], ['name', '성명'], ['action', '구분'], ['changes', '변경내용'], ['by', '변경자']]
  },
  resources: {
    sheet: '자료실',
    cols: [['id', 'ID'], ['category', '구분'], ['title', '제목'], ['desc', '설명'], ['url', 'URL'],
           ['fileId', '파일ID'], ['order', '정렬'], ['createdBy', '등록자'], ['createdAt', '등록일시']]
  },
  schedule: {
    sheet: '일정',
    cols: [['start', '시작일'], ['end', '종료일'], ['title', '제목'], ['type', '구분'], ['note', '비고'], ['id', 'ID']]
  },
  log: {
    sheet: '로그',
    cols: [['at', '일시'], ['email', '사용자'], ['action', '작업'], ['detail', '내용']]
  }
};

var Db = (function () {
  var ssCache = null;
  var memo = {};   // 한 번의 실행 안에서 같은 시트를 다시 읽지 않도록 보관
  var dirty = {};  // 이번 실행에서 쓰기가 일어난 표
  var hmCache = {}; // 표별 헤더 위치(한 실행 안에서 재사용)

  function ss() {
    if (ssCache) return ssCache;
    var id = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
    if (!id) throw new Error('설정이 필요합니다. Apps Script 편집기에서 setup()을 먼저 실행하세요.');
    ssCache = SpreadsheetApp.openById(id);
    return ssCache;
  }

  function sheetOf(table) {
    var def = SCHEMA[table];
    var sh = ss().getSheetByName(def.sheet);
    if (!sh) throw new Error('시트가 없습니다: ' + def.sheet);
    return sh;
  }

  /** 헤더 이름 → 열 인덱스(0-base) */
  function headerMap(sh, table) {
    if (hmCache[table]) return hmCache[table];
    var lastCol = sh.getLastColumn();
    var header = lastCol ? sh.getRange(1, 1, 1, lastCol).getValues()[0] : [];
    var map = {};
    SCHEMA[table].cols.forEach(function (c) {
      map[c[0]] = header.indexOf(c[1]);
    });
    hmCache[table] = { map: map, width: header.length };
    return hmCache[table];
  }

  function toCell(v) {
    if (v === undefined || v === null) return '';
    return v;
  }

  function fromCell(v, asText) {
    // 시트가 '1-1'을 날짜로 바꿔 둔 경우 원래 표기(월-일)로 복원
    if (asText && v instanceof Date) return Utilities.formatDate(v, 'Asia/Seoul', 'M-d');
    if (v instanceof Date) return Utilities.formatDate(v, 'Asia/Seoul', 'yyyy-MM-dd HH:mm');
    return v;
  }

  /** 전체 행을 객체 배열로(복사본). _row 에 시트 행 번호 보관 */
  function all(table) {
    if (!memo[table]) memo[table] = read(table);
    return memo[table].map(function (o) { var c = {}; for (var k in o) c[k] = o[k]; return c; });
  }

  function read(table) {
    if (!ss().getSheetByName(SCHEMA[table].sheet)) return [];   // 새로 추가된 표는 setup() 실행 전까지 빈 것으로 처리
    var sh = sheetOf(table);
    var values = sh.getDataRange().getValues();
    if (values.length < 2) return [];
    var hm = headerMap(sh, table).map;
    var textCols = {};
    (SCHEMA[table].textCols || []).forEach(function (k) { textCols[k] = true; });
    var out = [];
    for (var r = 1; r < values.length; r++) {
      var row = values[r];
      var obj = { _row: r + 1 };
      var empty = true;
      SCHEMA[table].cols.forEach(function (c) {
        var idx = hm[c[0]];
        var v = idx >= 0 ? fromCell(row[idx], textCols[c[0]]) : '';
        if (v !== '' && v !== null) empty = false;
        obj[c[0]] = v;
      });
      if (!empty) out.push(obj);
    }
    return out;
  }

  function rowArray(sh, table, obj, existing) {
    var hm = headerMap(sh, table);
    var arr = existing ? existing.slice() : new Array(hm.width).fill('');
    while (arr.length < hm.width) arr.push('');
    SCHEMA[table].cols.forEach(function (c) {
      var idx = hm.map[c[0]];
      if (idx >= 0 && obj.hasOwnProperty(c[0])) arr[idx] = toCell(obj[c[0]]);
    });
    return arr;
  }

  function insert(table, obj) {
    delete memo[table]; dirty[table] = 1;
    var sh = sheetOf(table);
    sh.appendRow(rowArray(sh, table, obj));
    return obj;
  }

  function insertMany(table, objs) {
    delete memo[table]; dirty[table] = 1;
    if (!objs.length) return;
    var sh = sheetOf(table);
    var rows = objs.map(function (o) { return rowArray(sh, table, o); });
    sh.getRange(sh.getLastRow() + 1, 1, rows.length, rows[0].length).setValues(rows);
  }

  /** key 필드 값으로 찾아 patch 적용. 반환: 갱신된 객체 또는 null */
  function update(table, keyField, keyValue, patch) {
    var sh = sheetOf(table);
    var rows = all(table);
    for (var i = 0; i < rows.length; i++) {
      if (String(rows[i][keyField]) === String(keyValue)) {
        var width = sh.getLastColumn();
        var current = sh.getRange(rows[i]._row, 1, 1, width).getValues()[0];
        var merged = rowArray(sh, table, patch, current);
        sh.getRange(rows[i]._row, 1, 1, merged.length).setValues([merged]);
        delete memo[table]; dirty[table] = 1;
        var out = {};
        Object.keys(rows[i]).forEach(function (k) { out[k] = rows[i][k]; });
        Object.keys(patch).forEach(function (k) { out[k] = patch[k]; });
        return out;
      }
    }
    return null;
  }

  function remove(table, keyField, keyValue) {
    var sh = sheetOf(table);
    var rows = all(table);
    for (var i = rows.length - 1; i >= 0; i--) {
      if (String(rows[i][keyField]) === String(keyValue)) {
        sh.deleteRow(rows[i]._row);
        delete memo[table]; dirty[table] = 1;
        return true;
      }
    }
    return false;
  }

  /** 시트가 없으면 만들고 헤더를 씁니다. */
  function ensureSheet(spreadsheet, table) {
    var def = SCHEMA[table];
    var sh = spreadsheet.getSheetByName(def.sheet);
    if (!sh) sh = spreadsheet.insertSheet(def.sheet);
    var headers = def.cols.map(function (c) { return c[1]; });
    sh.getRange(1, 1, 1, headers.length).setValues([headers]);
    sh.setFrozenRows(1);
    (def.textCols || []).forEach(function (k) {
      for (var i = 0; i < def.cols.length; i++) if (def.cols[i][0] === k) sh.getRange(1, i + 1, sh.getMaxRows(), 1).setNumberFormat('@');
    });
    sh.getRange(1, 1, 1, headers.length).setFontWeight('bold').setBackground('#e8f0fb');
    return sh;
  }

  /** 기존 시트에 새로 생긴 열(헤더)을 오른쪽 끝에 추가 */
  function ensureColumns(spreadsheet, table) {
    var def = SCHEMA[table];
    var sh = spreadsheet.getSheetByName(def.sheet);
    if (!sh) return;
    var lastCol = Math.max(sh.getLastColumn(), 1);
    var header = sh.getRange(1, 1, 1, lastCol).getValues()[0];
    var add = def.cols.map(function (c) { return c[1]; }).filter(function (h) { return header.indexOf(h) < 0; });
    if (!add.length) return;
    var start = header.filter(String).length + 1;
    sh.getRange(1, start, 1, add.length).setValues([add]).setFontWeight('bold').setBackground('#e8f0fb');
    hmCache = {};
  }

  return {
    ensureColumns: ensureColumns,
    ss: ss, all: all, insert: insert, insertMany: insertMany, update: update, remove: remove,
    ensureSheet: ensureSheet, clearMemo: function () { memo = {}; hmCache = {}; },
    takeDirty: function () { var k = Object.keys(dirty); dirty = {}; return k; },
    setSpreadsheet: function (s) { ssCache = s; memo = {}; hmCache = {}; }
  };
})();

function newId_(prefix) {
  return prefix + Utilities.getUuid().replace(/-/g, '').slice(0, 10);
}

function nowStr_() {
  return Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd HH:mm:ss');
}
