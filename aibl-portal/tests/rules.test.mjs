// 보안 규칙 테스트: npm test  (firebase emulators:exec 로 실행됨)
import { test, before, after, beforeEach } from "node:test";
import { readFileSync } from "node:fs";
import {
  initializeTestEnvironment, assertSucceeds, assertFails
} from "@firebase/rules-unit-testing";
import { doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, collection, query, where, arrayUnion } from "firebase/firestore";
import { ref, uploadString, getBytes } from "firebase/storage";

let env;
const CID = "2026-2_10001";
const OTHER = "2026-2_10002";
const users = {
  sup: "boss@hanyang.ac.kr",
  prof: "prof@hanyang.ac.kr",
  prof2: "prof2@hanyang.ac.kr",
  ta: "ta@hanyang.ac.kr",
  viewer: "student@hanyang.ac.kr",
  outsider: "someone@gmail.com"
};
const as = (k) => env.authenticatedContext(k, { email: users[k], email_verified: true });
const fs = (k) => as(k).firestore();
const st = (k) => as(k).storage();

before(async () => {
  env = await initializeTestEnvironment({
    projectId: "demo-aibl",
    firestore: { rules: readFileSync(new URL("../firestore.rules", import.meta.url), "utf8"), host: "127.0.0.1", port: 8080 },
    storage: { rules: readFileSync(new URL("../storage.rules", import.meta.url), "utf8"), host: "127.0.0.1", port: 9199 }
  });
});
after(async () => { await env.cleanup(); });
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, "roles", users.sup), { role: "super" });
    const base = { term: "2026-2", title: "연구실심화실습", dept: "A", professor: "P", budgetItems: [], submitted: false, reviewStatus: "" };
    await setDoc(doc(db, "courses", CID), { ...base, courseNo: "10001", ownerEmail: users.prof, delegates: [users.ta] });
    await setDoc(doc(db, "courses", OTHER), { ...base, courseNo: "10002", ownerEmail: users.prof2, delegates: [] });
    await setDoc(doc(db, "courses", CID, "files", "app1"), { kind: "application", name: "a.pdf", path: "x", uploadedBy: users.sup });
    await setDoc(doc(db, "resources", "r1"), { category: "서식", title: "서식3" });
    await setDoc(doc(db, "cases", OTHER), { published: true, title: "공개 사례" });
    await setDoc(doc(db, "cases", CID), { published: false, title: "비공개 사례" });
    await uploadString(ref(ctx.storage(), `courses/${CID}/report/r.pdf`), "x");
    await uploadString(ref(ctx.storage(), `resources/f.pdf`), "x");
  });
});

test("로그인: 한양 계정이 아닌 사용자와 비로그인 사용자는 아무것도 못 본다", async () => {
  await assertFails(getDoc(doc(fs("outsider"), "resources", "r1")));
  await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), "resources", "r1")));
  const unverified = env.authenticatedContext("u", { email: "x@hanyang.ac.kr", email_verified: false }).firestore();
  await assertFails(getDoc(doc(unverified, "resources", "r1")));
});

test("열람: 자료실·공개 사례만 읽고, 교과목·비공개 사례는 못 본다", async () => {
  const db = fs("viewer");
  await assertSucceeds(getDoc(doc(db, "resources", "r1")));
  await assertSucceeds(getBytes(ref(st("viewer"), "resources/f.pdf")));
  await assertSucceeds(getDocs(query(collection(db, "cases"), where("published", "==", true))));
  await assertFails(getDoc(doc(db, "cases", CID)));
  await assertFails(getDoc(doc(db, "courses", CID)));
  await assertFails(getDocs(collection(db, "courses")));
  await assertFails(setDoc(doc(db, "resources", "r2"), { title: "x" }));
  await assertFails(uploadString(ref(st("viewer"), "resources/g.pdf"), "x"));
  await assertFails(getBytes(ref(st("viewer"), `courses/${CID}/report/r.pdf`)));
});

test("관리자(교수자): 본인 교과목만 열람·업로드, 다른 교수 교과목은 불가", async () => {
  const db = fs("prof");
  await assertSucceeds(getDoc(doc(db, "courses", CID)));
  await assertSucceeds(getDocs(query(collection(db, "courses"), where("ownerEmail", "==", users.prof))));
  await assertSucceeds(getDoc(doc(db, "courses", CID, "files", "app1")));   // 본부 업로드 신청서 열람
  await assertSucceeds(getBytes(ref(st("prof"), `courses/${CID}/report/r.pdf`)));
  await assertSucceeds(uploadString(ref(st("prof"), `courses/${CID}/receipt/a.jpg`), "x"));
  await assertSucceeds(setDoc(doc(db, "courses", CID, "files", "f2"), { kind: "receipt", name: "a", path: "p", uploadedBy: users.prof }));
  await assertFails(getDoc(doc(db, "courses", OTHER)));
  await assertFails(getBytes(ref(st("prof2"), `courses/${CID}/report/r.pdf`)));
  await assertFails(uploadString(ref(st("prof2"), `courses/${CID}/report/b.pdf`), "x"));
  // 신청서는 본부만 업로드
  await assertFails(uploadString(ref(st("prof"), `courses/${CID}/application/a.pdf`), "x"));
  await assertFails(setDoc(doc(db, "courses", CID, "files", "f3"), { kind: "application", name: "a", path: "p", uploadedBy: users.prof }));
  await assertFails(deleteDoc(doc(db, "courses", CID, "files", "app1")));
  // 다른 사람 이름으로 업로드 기록 불가
  await assertFails(setDoc(doc(db, "courses", CID, "files", "f4"), { kind: "report", name: "a", path: "p", uploadedBy: users.ta }));
});

test("관리자: 예산 저장·제출·담당자 지정은 가능, 검토 상태·교수 이메일 변경은 불가", async () => {
  const db = fs("prof");
  await assertSucceeds(updateDoc(doc(db, "courses", CID), { budgetItems: [{ amount: 1000 }], budgetUpdatedAt: 1, budgetUpdatedBy: users.prof }));
  await assertSucceeds(updateDoc(doc(db, "courses", CID), { delegates: arrayUnion("new@hanyang.ac.kr") }));
  await assertFails(updateDoc(doc(db, "courses", CID), { reviewStatus: "지급완료" }));
  await assertFails(updateDoc(doc(db, "courses", CID), { ownerEmail: users.prof2 }));
  await assertFails(updateDoc(doc(db, "courses", CID), { budgetItems: [], reviewNote: "x" }));
  await assertSucceeds(updateDoc(doc(db, "courses", CID), { submitted: true, submittedAt: 1, submittedBy: users.prof, shortfallReason: "사유" }));
  // 제출 후에는 예산·파일 수정 불가, 제출 취소는 가능
  await assertFails(updateDoc(doc(db, "courses", CID), { budgetItems: [{ amount: 2000 }] }));
  await assertFails(uploadString(ref(st("prof"), `courses/${CID}/receipt/z.jpg`), "x"));
  await assertSucceeds(updateDoc(doc(db, "courses", CID), { submitted: false, submittedAt: null, submittedBy: users.prof }));
  await assertSucceeds(updateDoc(doc(db, "courses", CID), { budgetItems: [{ amount: 2000 }] }));
});

test("검토 완료(확인완료·지급완료)된 교과목은 교수자 수정 잠금", async () => {
  await env.withSecurityRulesDisabled((ctx) => updateDoc(doc(ctx.firestore(), "courses", CID), { reviewStatus: "확인완료" }));
  const db = fs("prof");
  await assertFails(updateDoc(doc(db, "courses", CID), { budgetItems: [{ amount: 1 }] }));
  await assertFails(updateDoc(doc(db, "courses", CID), { submitted: false }));
  await assertFails(uploadString(ref(st("prof"), `courses/${CID}/report/z.pdf`), "x"));
  await assertSucceeds(getDoc(doc(db, "courses", CID)));
});

test("담당자(대리): 지정된 교과목만 대리 업로드, 담당자 재지정은 불가", async () => {
  const db = fs("ta");
  await assertSucceeds(getDocs(query(collection(db, "courses"), where("delegates", "array-contains", users.ta))));
  await assertSucceeds(getDoc(doc(db, "courses", CID)));
  await assertSucceeds(uploadString(ref(st("ta"), `courses/${CID}/report/t.pdf`), "x"));
  await assertSucceeds(updateDoc(doc(db, "courses", CID), { budgetItems: [{ amount: 1 }], budgetUpdatedAt: 1, budgetUpdatedBy: users.ta }));
  await assertFails(updateDoc(doc(db, "courses", CID), { delegates: arrayUnion("friend@hanyang.ac.kr") }));
  await assertFails(getDoc(doc(db, "courses", OTHER)));
  await assertFails(uploadString(ref(st("ta"), `courses/${OTHER}/report/t.pdf`), "x"));
});

test("우수사례: 교수자는 작성 가능하나 공개 여부는 최종관리자만", async () => {
  const db = fs("prof");
  await assertSucceeds(getDoc(doc(db, "cases", CID)));
  await assertSucceeds(setDoc(doc(db, "cases", CID), { published: false, title: "수정" }));
  await assertFails(setDoc(doc(db, "cases", CID), { published: true, title: "수정" }));
  await assertFails(setDoc(doc(db, "cases", OTHER), { published: true, title: "남의 사례" }));
  await assertSucceeds(updateDoc(doc(fs("sup"), "cases", CID), { published: true }));
});

test("최종관리자: 모든 교과목·파일·권한 관리", async () => {
  const db = fs("sup");
  await assertSucceeds(getDocs(collection(db, "courses")));
  await assertSucceeds(setDoc(doc(db, "courses", "2026-2_9"), { term: "2026-2", ownerEmail: users.prof2, delegates: [] }));
  await assertSucceeds(uploadString(ref(st("sup"), `courses/${CID}/application/a.pdf`), "x"));
  await assertSucceeds(uploadString(ref(st("sup"), `resources/g.pdf`), "x"));
  await assertSucceeds(updateDoc(doc(db, "courses", CID), { reviewStatus: "지급완료" }));
  await assertSucceeds(setDoc(doc(db, "roles", users.prof2), { role: "super" }));
  await assertFails(setDoc(doc(db, "roles", users.viewer), { role: "admin" }));
  await assertFails(deleteDoc(doc(db, "roles", users.sup)));   // 본인 해제 금지
  // 교수자는 권한 부여 불가
  await assertFails(setDoc(doc(fs("prof"), "roles", users.prof), { role: "super" }));
  await assertFails(setDoc(doc(fs("prof"), "courses", "2026-2_x"), { ownerEmail: users.prof, delegates: [] }));
});
