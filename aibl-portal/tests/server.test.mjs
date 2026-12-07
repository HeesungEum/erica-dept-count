// 서버(Code.gs) 권한·제출 규칙 테스트:  npm test
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createWorld } from "./gas-mock.mjs";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const SUP = "boss@hanyang.ac.kr", PROF = "prof@hanyang.ac.kr", PROF2 = "prof2@hanyang.ac.kr";
const TA = "ta@hanyang.ac.kr", VIEWER = "student@hanyang.ac.kr";
const CID = "2026-2_10001", OTHER = "2026-2_10002";
const b64 = (s) => Buffer.from(s).toString("base64");
const file = (kind, name = "a.pdf") => ({ kind, name, mimeType: "application/pdf", b64: b64("%PDF test") });

let W;
const ok = (who, action, ...args) => W.api(who, action, ...args);
const denied = (who, action, ...args) => assert.throws(() => W.api(who, action, ...args), undefined, `${who} ${action} 는 막혀야 함`);

beforeEach(() => {
  W = createWorld();
  W.setup(SUP);
  ok(SUP, "upsertCourses", [
    { term: "2026-2", courseNo: "ABC3001", classNo: "10001", title: "연구실심화실습", dept: "기계", professor: "김", ownerEmail: PROF },
    { term: "2026-2", courseNo: "ABC3001", classNo: "10002", title: "연구실심화실습", dept: "화공", professor: "이", ownerEmail: PROF2 }
  ]);
  ok(PROF, "addDelegate", CID, TA);
});

test("setup: 시트·폴더 생성, 실행자는 최종관리자", () => {
  assert.equal(ok(SUP, "me").role, "최종관리자");
  const ss = Object.values(W.spreadsheets)[0];
  assert.deepEqual(ss.sheets.map((s) => s.name).sort(), ["교과목", "권한", "로그", "우수사례", "자료실", "파일"].sort());
  W.setup(SUP); // 다시 실행해도 안전
  assert.equal(ss.getSheetByName("권한").data.length, 2);
});

test("로그인: 한양 계정이 아니거나 이메일이 없으면 거부", () => {
  assert.throws(() => W.api("x@gmail.com", "me"), /hanyang\.ac\.kr 계정으로만/);
  assert.throws(() => W.api("", "me"), /로그인 정보/);
  assert.throws(() => W.api("x@hanyang.ac.kr.evil.com", "me"));
});

test("권한 표시: 열람·담당자·관리자", () => {
  assert.equal(ok(VIEWER, "me").role, "열람");
  assert.equal(ok(TA, "me").role, "담당자");
  assert.equal(ok(PROF, "me").role, "관리자");
});

test("열람: 자료실·공개 사례만, 교과목 접근 불가", () => {
  ok(SUP, "uploadResource", { category: "서식", title: "서식3", name: "f.hwp", mimeType: "x", b64: b64("hwp") });
  const res = ok(VIEWER, "resources");
  assert.equal(res.length, 1);
  assert.equal(ok(VIEWER, "download", res[0].id).name, "f.hwp");
  denied(VIEWER, "uploadResource", { category: "서식", title: "x", name: "a", b64: b64("a") });
  denied(VIEWER, "course", CID);
  assert.deepEqual(ok(VIEWER, "myCourses"), []);
  denied(VIEWER, "admin");
});

test("관리자(교수자): 본인 교과목만, 신청서 업로드 불가, 다른 교수 파일 다운로드 불가", () => {
  const appId = ok(SUP, "uploadCourseFile", CID, file("application"));
  assert.equal(ok(PROF, "download", appId).name, "a.pdf");       // 본부 업로드 신청서 열람
  denied(PROF, "uploadCourseFile", CID, file("application"));
  denied(PROF, "deleteCourseFile", CID, appId);
  const rep = ok(PROF, "uploadCourseFile", CID, file("report"));
  denied(PROF2, "download", rep);
  denied(PROF2, "course", CID);
  denied(PROF, "course", OTHER);
  denied(PROF, "uploadCourseFile", OTHER, file("report"));
  denied(PROF, "download", "file_does_not_exist");
  denied(PROF, "review", CID, "지급완료", "");
  denied(PROF, "updateCourse", CID, { ownerEmail: PROF2 });
});

test("등록되지 않은 드라이브 파일 ID로는 내려받을 수 없음", () => {
  const ss = Object.values(W.spreadsheets)[0];
  denied(VIEWER, "download", ss.id);
});

test("담당자: 지정된 교과목만 대리 업로드, 담당자 재지정 불가", () => {
  ok(TA, "uploadCourseFile", CID, file("report"));
  denied(TA, "addDelegate", CID, "friend@hanyang.ac.kr");
  denied(TA, "course", OTHER);
  ok(PROF, "removeDelegate", CID, TA);
  denied(TA, "course", CID);
});

test("제출: 서버가 보고서·영수증·금액을 다시 검사", () => {
  denied(PROF, "submit", CID, [], "");                               // 아무것도 없음
  ok(PROF, "uploadCourseFile", CID, file("report"));
  const r1 = ok(PROF, "uploadCourseFile", CID, file("receipt", "r1.png"));
  const r2 = ok(PROF, "uploadCourseFile", CID, file("receipt", "r2.png"));
  const items = [
    { date: "2026-09-15", item: "구독료", vendor: "OpenAI", amount: 540000, receiptFileId: r1 },
    { date: "2026-10-20", item: "라이선스", vendor: "A사", amount: 360000, receiptFileId: "" }
  ];
  assert.throws(() => W.api(PROF, "submit", CID, items, "사유"), /영수증 미첨부/);
  items[1].receiptFileId = r2;
  assert.throws(() => W.api(PROF, "submit", CID, items, ""), /미집행 사유/);       // 90만원 < 100만원
  // 다른 교과목 영수증 ID를 끼워 넣으면 연결이 무시됨
  const foreign = ok(SUP, "uploadCourseFile", OTHER, file("receipt"));
  assert.throws(() => W.api(PROF, "submit", CID, [{ ...items[0], receiptFileId: foreign }], "사유"), /영수증 미첨부/);
  ok(PROF, "submit", CID, items, "수강생 휴학");
  const c = ok(PROF, "course", CID).course;
  assert.equal(c.submitted, true);
  assert.equal(c.shortfallReason, "수강생 휴학");
  assert.equal(c.budgetItems.reduce((s, x) => s + x.amount, 0), 900000);
  // 제출 후 수정 잠금, 제출 취소 후 다시 가능
  denied(PROF, "saveBudget", CID, []);
  denied(TA, "uploadCourseFile", CID, file("other"));
  denied(PROF, "deleteCourseFile", CID, r1);
  ok(PROF, "unsubmit", CID);
  ok(PROF, "saveBudget", CID, items);
});

test("검토: 보완요청은 잠금 해제, 확인완료·지급완료는 완전 잠금", () => {
  ok(PROF, "uploadCourseFile", CID, file("report"));
  const r = ok(PROF, "uploadCourseFile", CID, file("receipt"));
  const items = [{ date: "2026-09-15", item: "구독료", vendor: "A", amount: 1000000, receiptFileId: r }];
  ok(PROF, "submit", CID, items, "");
  ok(SUP, "review", CID, "보완요청", "영수증 해상도 낮음");
  assert.equal(ok(PROF, "course", CID).course.submitted, false);
  ok(PROF, "saveBudget", CID, items);
  ok(PROF, "submit", CID, items, "");
  ok(SUP, "review", CID, "지급완료", "");
  denied(PROF, "unsubmit", CID);
  denied(PROF, "saveBudget", CID, []);
  denied(PROF, "uploadCourseFile", CID, file("other"));
  ok(SUP, "saveBudget", CID, items);   // 최종관리자는 가능
});

test("영수증 파일 삭제 시 집행 내역 연결도 해제", () => {
  const r = ok(PROF, "uploadCourseFile", CID, file("receipt"));
  ok(PROF, "saveBudget", CID, [{ date: "2026-09-01", item: "x", amount: 1, receiptFileId: r }]);
  ok(PROF, "deleteCourseFile", CID, r);
  assert.equal(ok(PROF, "course", CID).course.budgetItems[0].receiptFileId, "");
  assert.equal(W.files[r].trashed, true);
});

test("우수사례: 교수자 작성, 공개는 최종관리자만", () => {
  ok(PROF, "saveCase", CID, { feedback: "프롬프트 검토" });
  assert.equal(ok(VIEWER, "cases").length, 0);
  denied(VIEWER, "caseDetail", CID);
  denied(PROF, "setCasePublished", CID, true);
  denied(PROF2, "saveCase", CID, { feedback: "x" });
  ok(SUP, "setCasePublished", CID, true);
  assert.equal(ok(VIEWER, "cases").length, 1);
  assert.equal(ok(VIEWER, "caseDetail", CID).feedback, "프롬프트 검토");
  ok(PROF, "saveCase", CID, { feedback: "수정" });                    // 수정해도 공개 상태 유지
  assert.equal(ok(VIEWER, "caseDetail", CID).published, true);
});

test("최종관리자 관리: 추가·해제, 본인 해제 불가", () => {
  denied(PROF, "addSuper", PROF, "");
  ok(SUP, "addSuper", PROF2, "실무자");
  assert.equal(ok(PROF2, "me").isSuper, true);
  denied(SUP, "removeSuper", SUP);
  ok(PROF2, "removeSuper", SUP);
  assert.equal(ok(SUP, "me").isSuper, false);
});

test("교과목 등록 검증 및 수업번호 텍스트 유지", () => {
  denied(SUP, "upsertCourses", [{ term: "2026-2", classNo: "1", ownerEmail: "x@gmail.com" }]);
  denied(SUP, "upsertCourses", [{ term: "2026-2", classNo: "../x", ownerEmail: PROF }]);
  denied(SUP, "upsertCourses", [{ term: "2026-2", courseNo: "ABC3001", ownerEmail: PROF }]);   // 수업번호 필수
  ok(SUP, "upsertCourses", [{ term: "2026-2", courseNo: "0012", classNo: "00123", title: "t", ownerEmail: PROF }]);
  assert.ok(ok(PROF, "me").owned.some((c) => c.classNo === "00123" && c.courseNo === "0012"));
  ok(SUP, "uploadCourseFile", "2026-2_00123", file("application"));
  denied(SUP, "deleteCourse", "2026-2_00123");                       // 파일이 있으면 삭제 불가
});

test("파일 크기 제한(20MB)", () => {
  const big = { kind: "report", name: "big.pdf", mimeType: "application/pdf", b64: Buffer.alloc(21 * 1024 * 1024).toString("base64") };
  assert.throws(() => W.api(PROF, "uploadCourseFile", CID, big), /20MB/);
});

test("알 수 없는 요청 거부", () => {
  assert.throws(() => W.apiRaw(SUP, "constructor", []), /알 수 없는 요청/);
  assert.throws(() => W.apiRaw(SUP, "__proto__", []), /알 수 없는 요청/);
});

test("clientCode: 화면 로직 전체를 실행 가능한 코드로 전달", () => {
  const code = W.clientCode();
  assert.doesNotThrow(() => new vm.Script(code));
  const src = readFileSync(new URL("../src/ClientApp.gs", import.meta.url), "utf8");
  const body = src.slice(src.indexOf("function AIBL_CLIENT_APP_"));
  assert.equal(code, "(" + body.trimEnd() + ")();");
  assert.match(code, /\nstart\(\);\n\}\)\(\);$/);
});

test("분반: 같은 학수번호라도 수업번호가 다르면 별개 교과목", () => {
  const all = ok(SUP, "myCourses");
  assert.equal(all.filter((c) => c.courseNo === "ABC3001").length, 2);
  assert.deepEqual(all.map((c) => c.id).sort(), [CID, OTHER].sort());
  // 같은 수업번호로 다시 등록하면 새로 만들지 않고 정보만 갱신
  ok(SUP, "upsertCourses", [{ term: "2026-2", courseNo: "ABC3001", classNo: "10001", title: "변경", ownerEmail: PROF }]);
  assert.equal(ok(SUP, "myCourses").length, 2);
  assert.equal(ok(PROF, "course", CID).course.title, "변경");
  // 한 번에 같은 수업번호 두 줄은 거부
  denied(SUP, "upsertCourses", [
    { term: "2026-2", classNo: "20001", ownerEmail: PROF }, { term: "2026-2", classNo: "20001", ownerEmail: PROF2 }]);
  // 정보 수정에서 다른 분반의 수업번호로 바꾸는 것은 거부
  denied(SUP, "updateCourse", CID, { classNo: "10002", ownerEmail: PROF, title: "t" });
  ok(SUP, "updateCourse", CID, { courseNo: "ABC3002", classNo: "10009", ownerEmail: PROF, title: "t" });
  const c = ok(PROF, "course", CID).course;
  assert.equal(c.classNo, "10009"); assert.equal(c.courseNo, "ABC3002"); assert.equal(c.id, CID); // 내부 ID는 유지
});

test("기존 시트에 수업번호 열이 없어도 자동으로 추가", () => {
  const sh = Object.values(W.spreadsheets)[0].getSheetByName("교과목");
  const idx = sh.data[0].indexOf("classNo");
  sh.data.forEach((r) => r.splice(idx, 1));                 // 예전 버전 시트 흉내
  assert.equal(sh.data[0].indexOf("classNo"), -1);
  ok(SUP, "upsertCourses", [{ term: "2026-2", courseNo: "X1", classNo: "30001", title: "t", ownerEmail: PROF }]);
  assert.ok(sh.data[0].includes("classNo"));
  assert.ok(ok(PROF, "me").owned.some((c) => c.classNo === "30001"));
});

test("캐시: 조회는 시트를 다시 열지 않고, 저장하면 바로 새 값이 보임", () => {
  ok(PROF, "course", CID); ok(VIEWER, "resources");   // 캐시 채움
  const before = W.opens;
  ok(PROF, "course", CID); ok(PROF, "me"); ok(VIEWER, "resources");
  assert.equal(W.opens, before, "캐시된 조회는 스프레드시트를 열지 않아야 함");
  ok(PROF, "saveBudget", CID, [{ id: "a", item: "GPT", amount: 300000, vendor: "", note: "" }]);
  assert.equal(ok(PROF, "course", CID).course.budgetItems.reduce((t, x) => t + x.amount, 0), 300000);
  ok(PROF, "removeDelegate", CID, TA);
  assert.equal(ok(TA, "me").role, "열람");       // 권한 변경도 즉시 반영
  denied(TA, "course", CID);
});

test("캐시: 쓰기 요청은 캐시가 아닌 시트의 최신 값으로 판단", () => {
  ok(PROF, "course", CID);                       // 캐시 채움
  const sh = Object.values(W.spreadsheets)[0].getSheetByName("교과목");
  const col = sh.data[0].indexOf("delegates");
  sh.data.forEach((r, i) => { if (i && r[0] === CID) r[col] = ""; });   // 시트에서 직접 담당자 삭제
  assert.throws(() => W.api(TA, "uploadCourseFile", CID, file("report")));
});

test("첫 화면 데이터(boot): 화면 코드·내 정보·공지를 한 번에, 스크립트 안전 문자열", () => {
  const raw = W.boot(PROF);
  assert.ok(!raw.includes("<"), "< 는 이스케이프되어야 함");
  const b = JSON.parse(raw);
  assert.equal(b.me.email, PROF); assert.equal(b.me.role, "관리자");
  assert.ok(Array.isArray(b.resources));
  assert.ok(b.code.includes("AIBL_CLIENT_APP_") || b.code.includes("function"));
  new vm.Script(b.code);                          // 문법 오류 없음
  const bad = JSON.parse(W.boot("x@gmail.com"));
  assert.ok(bad.error && !bad.me);
});

test("지원금 초과: 100만원을 넘어도 사유 없이 제출 가능", () => {
  ok(PROF, "uploadCourseFile", CID, file("report"));
  const r1 = ok(PROF, "uploadCourseFile", CID, file("receipt"));
  const items = [{ date: "2026-09-15", item: "구독료", vendor: "OpenAI", amount: 1080000, receiptFileId: r1 }];
  ok(PROF, "submit", CID, items, "");
  const c = ok(PROF, "course", CID).course;
  assert.equal(c.submitted, true); assert.equal(c.shortfallReason, "");
});
