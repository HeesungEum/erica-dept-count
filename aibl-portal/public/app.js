// AiBL 관리 포털 — 화면 로직
// 실제 접근 통제는 firestore.rules / storage.rules 가 담당하고, 이 파일은 권한에 맞는 화면만 보여 줍니다.
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth, GoogleAuthProvider, signInWithPopup, signInWithCredential, signOut, onAuthStateChanged, connectAuthEmulator }
  from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getFirestore, doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, addDoc, collection, query, where,
  serverTimestamp, arrayUnion, arrayRemove, writeBatch, connectFirestoreEmulator
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { getStorage, ref, uploadBytesResumable, getDownloadURL, deleteObject, connectStorageEmulator }
  from "https://www.gstatic.com/firebasejs/10.12.2/firebase-storage.js";
import { FIREBASE_CONFIG, ALLOWED_DOMAIN, PROGRAM } from "./config.js";

/* ───────────── 공통 도구 ───────────── */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const won = (n) => (Number(n) || 0).toLocaleString("ko-KR") + "원";
const toNum = (v) => Number(String(v ?? "").replace(/[^\d-]/g, "")) || 0;
const fmtTs = (ts) => (ts && ts.toDate ? ts.toDate().toLocaleString("ko-KR", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }) : "");
const fmtSize = (b) => (b > 1048576 ? (b / 1048576).toFixed(1) + "MB" : Math.max(1, Math.round(b / 1024)) + "KB");
const ext = (name) => (String(name).split(".").pop() || "").slice(0, 4).toUpperCase();
const isHyEmail = (e) => new RegExp("^[^@\\s]+@" + ALLOWED_DOMAIN.replace(/\./g, "\\.") + "$", "i").test(String(e).trim());
const uid = () => Math.random().toString(36).slice(2, 10);

function toast(text, err) {
  const t = $("#toast");
  t.textContent = text; t.classList.toggle("err", !!err); t.classList.add("show");
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove("show"), 3200);
}
function errText(e) {
  const c = e && e.code;
  if (c === "permission-denied" || c === "storage/unauthorized") return "권한이 없습니다.";
  if (c === "unavailable") return "네트워크 연결을 확인해 주세요.";
  return (e && e.message) || "오류가 발생했습니다.";
}

const KIND = {
  application: "신청서",
  report: "결과보고서",
  receipt: "영수증",
  other: "기타 증빙"
};
const RES_CATS = ["공문", "가이드라인", "서식", "기타"];
const REVIEW = ["", "검토중", "보완요청", "확인완료", "지급완료"];
const LOCKED_REVIEW = ["확인완료", "지급완료"];
const CASE_FIELDS = [
  ["enrollment", "학기·수강 인원"],
  ["feedback", "질문 피드백 체계 (프롬프트 검토, AI 결과 신빙성 확인 방법)"],
  ["measure", "질문 성장과정 측정 도구 (루브릭 등)"],
  ["critical", "비판적 사고·문제정의 활동 및 과제"],
  ["lab", "연구실 연계 및 대학원 진학 동기 부여 활동"],
  ["ethics", "AI 윤리·정보보호 관리 방법"],
  ["budget", "예산 집행 내역 (교육과정개발비 / AI 학습지원비)"],
  ["issues", "운영 중 이슈와 해결 방법"],
  ["outcomes", "성과 (학생 반응, 변화 등)"],
  ["improve", "개선점 및 내년 적용 제안"],
  ["shareable", "우수 사례 활용 가능 여부"]
];

/* ───────────── Firebase ───────────── */
const S = { user: null, email: "", isSuper: false, owned: [], delegated: [] };
let auth, db, storage;

// 로컬 시험용: localhost 에서 ?emu=1 로 열면 Firebase 에뮬레이터에 연결 (배포 주소에서는 동작하지 않음)
const EMU = /^(localhost|127\.0\.0\.1)$/.test(location.hostname) && /[?&]emu=1/.test(location.search);
const configured = EMU || (FIREBASE_CONFIG && FIREBASE_CONFIG.apiKey && !/YOUR_/.test(FIREBASE_CONFIG.apiKey));
const gateMsg = (t, err) => { const m = $("#gateMsg"); m.textContent = t; m.classList.toggle("err", !!err); };

if (!configured) {
  gateMsg("Firebase 설정이 아직 완료되지 않았습니다. (public/config.js)", true);
  $("#btnLogin").disabled = true;
} else {
  const app = initializeApp(EMU ? { apiKey: "demo-key", projectId: "demo-aibl", authDomain: "localhost", storageBucket: "demo-aibl.appspot.com" } : FIREBASE_CONFIG);
  auth = getAuth(app); db = getFirestore(app); storage = getStorage(app);
  if (EMU) {
    connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
    connectFirestoreEmulator(db, "127.0.0.1", 8080);
    connectStorageEmulator(storage, "127.0.0.1", 9199);
    window.__emuLogin = (email) => signInWithCredential(auth,
      GoogleAuthProvider.credential(JSON.stringify({ sub: email, email, email_verified: true })));
  }

  $("#btnLogin").addEventListener("click", async () => {
    gateMsg("로그인 창을 여는 중…"); $("#btnLogin").disabled = true;
    try {
      const p = new GoogleAuthProvider();
      p.setCustomParameters({ hd: ALLOWED_DOMAIN, prompt: "select_account" });
      await signInWithPopup(auth, p);
    } catch (e) {
      $("#btnLogin").disabled = false;
      const c = e && e.code;
      gateMsg(c === "auth/popup-closed-by-user" || c === "auth/cancelled-popup-request" ? "로그인이 취소되었습니다."
        : c === "auth/popup-blocked" ? "팝업이 차단되었습니다. 팝업을 허용한 뒤 다시 시도해 주세요."
        : c === "auth/unauthorized-domain" ? "이 주소는 로그인 허용 도메인에 등록되지 않았습니다."
        : "로그인에 실패했습니다. 잠시 후 다시 시도해 주세요.", true);
    }
  });
  $("#btnLogout").addEventListener("click", async () => { await signOut(auth); location.hash = ""; location.reload(); });

  onAuthStateChanged(auth, async (user) => {
    if (!user) { $("#btnLogin").disabled = false; return; }
    const email = (user.email || "").toLowerCase();
    if (!user.emailVerified || !email.endsWith("@" + ALLOWED_DOMAIN)) {
      await signOut(auth);
      $("#btnLogin").disabled = false;
      gateMsg(ALLOWED_DOMAIN + " 계정으로만 이용할 수 있습니다.", true);
      return;
    }
    S.user = user; S.email = email;
    gateMsg("권한을 확인하는 중…");
    try {
      await loadRoles();
    } catch (e) {
      gateMsg("권한 정보를 불러오지 못했습니다. " + errText(e), true);
      $("#btnLogin").disabled = false;
      return;
    }
    $("#gate").hidden = true; $("#view").hidden = false; $("#nav").hidden = false; $("#userBar").hidden = false;
    $("#userEmail").textContent = email;
    window.addEventListener("hashchange", route);
    route();
  });
}

async function loadRoles() {
  const r = await getDoc(doc(db, "roles", S.email));
  S.isSuper = r.exists() && r.data().role === "super";
  const col = collection(db, "courses");
  const [o, d] = await Promise.all([
    getDocs(query(col, where("ownerEmail", "==", S.email))),
    getDocs(query(col, where("delegates", "array-contains", S.email)))
  ]);
  S.owned = o.docs.map((x) => ({ id: x.id, ...x.data() }));
  S.delegated = d.docs.map((x) => ({ id: x.id, ...x.data() }));
  const label = S.isSuper ? "최종관리자" : S.owned.length ? "관리자" : S.delegated.length ? "담당자" : "열람";
  $("#roleBadge").textContent = label;
  $("#navMy").hidden = !(S.isSuper || S.owned.length || S.delegated.length);
  $("#navAdmin").hidden = !S.isSuper;
}
const roleOn = (c) => S.isSuper ? "super" : c.ownerEmail === S.email ? "owner" : (c.delegates || []).includes(S.email) ? "delegate" : "";

/* ───────────── 라우터 ───────────── */
const view = () => $("#view");
async function route() {
  const h = location.hash.replace(/^#\/?/, "");
  const [name, arg] = [h.split("/")[0], decodeURIComponent(h.split("/").slice(1).join("/"))];
  if (/^g\d$/.test(name)) return; // 가이드라인 목차 앵커
  $$("#nav a").forEach((a) => a.classList.toggle("on", a.dataset.route === (name === "course" ? "my" : name === "case" ? "cases" : name)));
  window.onbeforeunload = null;
  view().innerHTML = '<p class="muted">불러오는 중…</p>';
  window.scrollTo(0, 0);
  try {
    if (name === "guide") return renderGuide();
    if (name === "resources") return await renderResources();
    if (name === "my") return await renderMy();
    if (name === "course" && arg) return await renderCourse(arg);
    if (name === "cases") return await renderCases();
    if (name === "case" && arg) return await renderCase(arg);
    if (name === "admin" && S.isSuper) return await renderAdmin();
    return await renderHome();
  } catch (e) {
    if (e && e.code === "permission-denied") {
      view().innerHTML = '<div class="card"><p class="note bad">이 화면을 볼 권한이 없습니다. 본인 교과목이 아니거나 권한이 아직 부여되지 않았습니다.</p></div>';
      return;
    }
    console.error(e);
    view().innerHTML = `<div class="card"><p class="note bad">화면을 불러오지 못했습니다: ${esc(errText(e))}</p></div>`;
  }
}

/* ───────────── 홈 ───────────── */
function dday() {
  const end = new Date(PROGRAM.reportDeadline + "T23:59:59+09:00");
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const d = Math.ceil((new Date(PROGRAM.reportDeadline + "T00:00:00+09:00") - today) / 86400000);
  if (new Date() > end) return "마감";
  return d === 0 ? "D-Day" : "D-" + d;
}
async function renderHome() {
  let notices = [];
  try {
    const s = await getDocs(collection(db, "resources"));
    notices = s.docs.map((x) => ({ id: x.id, ...x.data() }))
      .sort((a, b) => (b.uploadedAt?.seconds || 0) - (a.uploadedAt?.seconds || 0)).slice(0, 5);
  } catch (e) { /* 자료실 읽기 실패 시 목록 생략 */ }
  const mine = [...S.owned, ...S.delegated.filter((c) => !S.owned.find((o) => o.id === c.id))];
  view().innerHTML = `
    <div class="hero">
      <div>
        <h1>AiBL 관리 포털</h1>
        <p>${esc(PROGRAM.name)} · ${esc(PROGRAM.currentTerm)}학기 결과보고서·증빙서류 제출</p>
      </div>
      <div class="dday"><b>${dday()}</b><span>결과보고서 제출 기한 ${esc(PROGRAM.reportDeadline.replace(/-/g, "."))}</span></div>
    </div>

    ${mine.length ? `
    <div class="card">
      <div class="card-head"><h2>내 교과목</h2><a class="btn sm" href="#/my">전체 보기</a></div>
      <div class="grid-2">${mine.map(courseCard).join("")}</div>
    </div>` : ""}

    ${S.isSuper ? `<div class="note">최종관리자로 로그인했습니다. <a href="#/admin">관리 화면</a>에서 제출 현황과 교과목·권한을 관리할 수 있습니다.</div><br>` : ""}

    <div class="grid-3">
      <a class="card course-card" href="#/guide"><h3>📘 가이드라인</h3><p class="muted small">AiBL 개념, 결과보고서 작성 방법, 증빙서류 목록과 제출 기한</p></a>
      <a class="card course-card" href="#/resources"><h3>📂 자료실</h3><p class="muted small">공문, 가이드라인, 서식(서식1~3) 내려받기</p></a>
      <a class="card course-card" href="#/cases"><h3>⭐ 우수사례</h3><p class="muted small">AiBL 운영 사례 — 다음 학기 신청 시 참고</p></a>
    </div>

    <div class="grid-2">
      <div class="card">
        <h2>주요 일정</h2>
        <div class="timeline">
          <div><b>2026.08.21.(금)</b><span>모집 공고</span></div>
          <div><b>~2026.09.04.(금)</b><span>선정 결과 통보 (10개 교과목)</span></div>
          <div><b>2026.12.21.(월)</b><span>종강일</span></div>
          <div class="hl"><b>~2026.12.31.(목)</b><span>최종 결과보고서·증빙 제출</span></div>
          <div><b>~2027.01.13.(수)</b><span>교육과정개발비 지급</span></div>
        </div>
      </div>
      <div class="card">
        <div class="card-head"><h2>최근 자료</h2><a class="btn sm" href="#/resources">자료실</a></div>
        ${notices.length ? `<ul class="list">${notices.map((n) => `
          <li><span class="chip info">${esc(n.category)}</span><span class="grow">${esc(n.title)}</span><span class="meta">${fmtTs(n.uploadedAt).slice(0, 12)}</span></li>`).join("")}</ul>`
          : '<p class="empty">등록된 자료가 없습니다.</p>'}
      </div>
    </div>

    <div class="card">
      <h2>내 권한</h2>
      <table class="kv">
        <tr><th>계정</th><td>${esc(S.email)}</td></tr>
        <tr><th>권한</th><td><b>${esc($("#roleBadge").textContent)}</b></td></tr>
        <tr><th>안내</th><td class="muted small">
          열람: 한양 계정 로그인 시 자료실·가이드라인·공개 우수사례 열람 ·
          담당자: 교수자·최종관리자가 지정한 교과목의 서류 대리 열람·업로드 ·
          관리자: 선정 교수자 — 본인 교과목 서류 열람·업로드, 담당자 지정 ·
          최종관리자: 모든 권한</td></tr>
        <tr><th>문의</th><td>${esc(PROGRAM.contact)}</td></tr>
      </table>
    </div>`;
}

function statusChip(c) {
  if (c.reviewStatus) {
    const cls = c.reviewStatus === "보완요청" ? "bad" : c.reviewStatus === "검토중" ? "info" : "ok";
    return `<span class="chip ${cls}">${esc(c.reviewStatus)}</span>`;
  }
  return c.submitted ? '<span class="chip ok">제출완료</span>' : '<span class="chip warn">미제출</span>';
}
function courseCard(c) {
  const total = (c.budgetItems || []).reduce((s, x) => s + toNum(x.amount), 0);
  return `<a class="card course-card" href="#/course/${encodeURIComponent(c.id)}" style="margin:0">
    <div class="row between"><span class="chip">${esc(c.term)} · ${esc(c.courseNo)}</span>${statusChip(c)}</div>
    <h3 style="margin-top:8px">${esc(c.title)}</h3>
    <div class="muted small">${esc(c.dept)} · ${esc(c.professor)} 교수 ${roleOn(c) === "delegate" ? '<span class="chip info">담당자</span>' : ""}</div>
    <div class="small" style="margin-top:6px">${esc(PROGRAM.budgetLabel)} 집행 ${won(total)} / ${won(PROGRAM.budgetLimit)}</div>
  </a>`;
}

/* ───────────── 가이드라인 ───────────── */
function renderGuide() {
  view().innerHTML = "";
  view().appendChild($("#tplGuide").content.cloneNode(true));
  $$(".toc a", view()).forEach((a) => a.addEventListener("click", (ev) => {
    ev.preventDefault(); document.getElementById(a.getAttribute("href").slice(1))?.scrollIntoView({ behavior: "smooth" });
  }));
}

/* ───────────── 파일 업로드·다운로드 ───────────── */
function checkFile(file) {
  if (!file) throw new Error("파일을 선택해 주세요.");
  if (file.size > PROGRAM.maxFileMB * 1048576) throw new Error(`파일은 ${PROGRAM.maxFileMB}MB 이하만 올릴 수 있습니다.`);
}
function safeName(n) { return String(n).replace(/[\\/#?[\]*\u0000-\u001f]/g, "_").slice(-120); }
async function putFile(path, file, onProgress) {
  const task = uploadBytesResumable(ref(storage, path), file, { contentType: file.type || "application/octet-stream" });
  await new Promise((res, rej) => task.on("state_changed",
    (s) => onProgress && onProgress(Math.round((s.bytesTransferred / s.totalBytes) * 100)), rej, res));
}
async function uploadCourseFile(cid, kind, file, onProgress) {
  checkFile(file);
  const path = `courses/${cid}/${kind}/${Date.now()}_${safeName(file.name)}`;
  await putFile(path, file, onProgress);
  try {
    const d = await addDoc(collection(db, "courses", cid, "files"), {
      kind, name: file.name, path, size: file.size, contentType: file.type || "",
      uploadedBy: S.email, uploadedAt: serverTimestamp()
    });
    return d.id;
  } catch (e) {
    await deleteObject(ref(storage, path)).catch(() => {});
    throw e;
  }
}
async function openFile(path) {
  const w = window.open("", "_blank");
  try {
    const url = await getDownloadURL(ref(storage, path));
    if (w) w.location = url; else location.href = url;
  } catch (e) { if (w) w.close(); toast("파일을 열 수 없습니다. " + errText(e), true); }
}
document.addEventListener("click", (ev) => {
  const b = ev.target.closest("[data-open]");
  if (b) { ev.preventDefault(); openFile(b.dataset.open); }
});
function fileRow(f, canDelete, extra = "") {
  return `<li>
    <span class="file-icon">${esc(ext(f.name))}</span>
    <span class="grow"><button class="btn link" data-open="${esc(f.path)}">${esc(f.name)}</button>
      <div class="meta">${fmtSize(f.size || 0)} · ${esc(f.uploadedBy)} · ${fmtTs(f.uploadedAt)}</div></span>
    ${extra}
    ${canDelete ? `<button class="btn sm danger" data-del="${esc(f.id)}">삭제</button>` : ""}
  </li>`;
}

/* ───────────── 자료실 ───────────── */
async function renderResources() {
  const s = await getDocs(collection(db, "resources"));
  const items = s.docs.map((x) => ({ id: x.id, ...x.data() }))
    .sort((a, b) => (b.uploadedAt?.seconds || 0) - (a.uploadedAt?.seconds || 0));
  view().innerHTML = `
    <div class="page-head"><h1>자료실</h1><p class="muted">공문, 가이드라인, 서식을 내려받을 수 있습니다.</p></div>
    ${S.isSuper ? `
    <div class="card">
      <h2>자료 등록 <span class="chip info">최종관리자</span></h2>
      <div class="form-grid">
        <div><label>분류</label><select id="rCat">${RES_CATS.map((c) => `<option>${c}</option>`).join("")}</select></div>
        <div style="grid-column: span 2"><label>제목</label><input id="rTitle" placeholder="예: [서식3] 운영 결과보고서"></div>
        <div><label>파일</label><input type="file" id="rFile"></div>
      </div>
      <div style="margin-top:10px"><label>설명 (선택)</label><input id="rDesc" placeholder="예: 2026-2학기 결과보고서 제출용"></div>
      <div class="row end" style="margin-top:12px"><span class="progress" id="rProg"></span><button class="btn primary" id="rSave">등록</button></div>
    </div>` : ""}
    ${RES_CATS.map((cat) => {
      const list = items.filter((x) => x.category === cat);
      return `<div class="card"><h2>${cat}</h2>${list.length ? `<ul class="list">${list.map((r) => `
        <li><span class="file-icon">${esc(ext(r.fileName))}</span>
          <span class="grow"><b>${esc(r.title)}</b>${r.desc ? `<div class="small muted">${esc(r.desc)}</div>` : ""}
            <div class="meta">${esc(r.fileName)} · ${fmtSize(r.size || 0)} · ${fmtTs(r.uploadedAt)}</div></span>
          <button class="btn sm" data-open="${esc(r.path)}">내려받기</button>
          ${S.isSuper ? `<button class="btn sm danger" data-rdel="${esc(r.id)}">삭제</button>` : ""}
        </li>`).join("")}</ul>` : '<p class="empty">등록된 자료가 없습니다.</p>'}</div>`;
    }).join("")}`;

  if (!S.isSuper) return;
  $("#rSave").addEventListener("click", async (ev) => {
    const btn = ev.currentTarget, file = $("#rFile").files[0], title = $("#rTitle").value.trim();
    try {
      checkFile(file);
      if (!title) throw new Error("제목을 입력해 주세요.");
      btn.disabled = true;
      const path = `resources/${Date.now()}_${safeName(file.name)}`;
      await putFile(path, file, (p) => ($("#rProg").textContent = `업로드 ${p}%`));
      await addDoc(collection(db, "resources"), {
        category: $("#rCat").value, title, desc: $("#rDesc").value.trim(), fileName: file.name, path, size: file.size,
        uploadedBy: S.email, uploadedAt: serverTimestamp()
      });
      toast("등록했습니다."); renderResources();
    } catch (e) { toast(errText(e), true); btn.disabled = false; }
  });
  $$("[data-rdel]").forEach((b) => b.addEventListener("click", async () => {
    const r = items.find((x) => x.id === b.dataset.rdel);
    if (!confirm(`"${r.title}" 자료를 삭제할까요?`)) return;
    try {
      await deleteObject(ref(storage, r.path)).catch((e) => { if (e.code !== "storage/object-not-found") throw e; });
      await deleteDoc(doc(db, "resources", r.id));
      toast("삭제했습니다."); renderResources();
    } catch (e) { toast(errText(e), true); }
  }));
}

/* ───────────── 내 교과목 ───────────── */
async function allCourses() {
  const s = await getDocs(collection(db, "courses"));
  return s.docs.map((x) => ({ id: x.id, ...x.data() }))
    .sort((a, b) => String(b.term).localeCompare(String(a.term)) || String(a.courseNo).localeCompare(String(b.courseNo)));
}
async function renderMy() {
  await loadRoles();
  let list;
  if (S.isSuper) list = await allCourses();
  else list = [...S.owned, ...S.delegated.filter((c) => !S.owned.find((o) => o.id === c.id))];
  view().innerHTML = `
    <div class="page-head"><h1>제출하기</h1>
      <p class="muted">${S.isSuper ? "모든 선정 교과목입니다." : "본인이 담당하는(또는 대리 업로드를 맡은) 교과목입니다."} 교과목을 눌러 서류를 제출하세요.</p></div>
    ${list.length ? `<div class="grid-2">${list.map(courseCard).join("")}</div>`
      : `<div class="card"><p class="empty">배정된 교과목이 없습니다. 선정 교수자인데 보이지 않으면 ${esc(PROGRAM.contact)}로 문의해 주세요.</p></div>`}`;
}

/* ───────────── 교과목 상세 (제출 화면) ───────────── */
async function renderCourse(cid) {
  const cs = await getDoc(doc(db, "courses", cid));
  if (!cs.exists()) { view().innerHTML = '<div class="card"><p class="note bad">교과목을 찾을 수 없습니다.</p></div>'; return; }
  const c = { id: cs.id, ...cs.data() };
  const role = roleOn(c);
  if (!role) { view().innerHTML = '<div class="card"><p class="note bad">이 교과목에 대한 권한이 없습니다.</p></div>'; return; }
  const fs = await getDocs(collection(db, "courses", cid, "files"));
  const files = fs.docs.map((x) => ({ id: x.id, ...x.data() }))
    .sort((a, b) => (a.uploadedAt?.seconds || 0) - (b.uploadedAt?.seconds || 0));
  let caseDoc = null;
  try { const k = await getDoc(doc(db, "cases", cid)); if (k.exists()) caseDoc = k.data(); } catch (e) { /* 없음 */ }

  const isSuper = role === "super";
  const reviewLocked = LOCKED_REVIEW.includes(c.reviewStatus);
  const editable = isSuper || (!reviewLocked && !c.submitted);
  const byKind = (k) => files.filter((f) => f.kind === k);
  const B = { items: (c.budgetItems || []).map((x) => ({ id: x.id || uid(), ...x })), dirty: false };
  const fileById = (id) => files.find((f) => f.id === id);
  const limit = PROGRAM.budgetLimit;

  view().innerHTML = `
    <div class="crumbs"><a href="#/my">제출하기</a> › ${esc(c.title)}</div>
    <div class="card">
      <div class="card-head">
        <div><span class="chip">${esc(c.term)}학기 · ${esc(c.courseNo)}</span>
          <h1 style="margin:8px 0 2px">${esc(c.title)}</h1>
          <div class="muted">${esc(c.dept)} · ${esc(c.professor)} 교수 (${esc(c.ownerEmail)})</div></div>
        <div style="text-align:right">${statusChip(c)}
          <div class="small muted" style="margin-top:4px">내 권한: ${role === "super" ? "최종관리자" : role === "owner" ? "관리자(교수자)" : "담당자(대리)"}</div></div>
      </div>
      ${c.submitted ? `<p class="note ok">${fmtTs(c.submittedAt)} ${esc(c.submittedBy || "")} 님이 최종 제출했습니다.${!isSuper && !reviewLocked ? " 수정하려면 아래 ‘제출 취소’를 누르세요." : ""}</p>` : ""}
      ${c.reviewStatus === "보완요청" ? `<p class="note bad"><b>본부 보완요청</b> ${esc(c.reviewNote || "")}</p>` : ""}
      ${c.reviewStatus && c.reviewStatus !== "보완요청" && c.reviewNote ? `<p class="note">본부 메모: ${esc(c.reviewNote)}</p>` : ""}
      ${!c.submitted && !reviewLocked ? `<p class="note warn">제출 기한: <b>${esc(PROGRAM.reportDeadline.replace(/-/g, "."))}</b> (${dday()}) — 결과보고서·집행 내역·영수증을 모두 올린 뒤 맨 아래 ‘최종 제출’을 눌러 주세요.</p>` : ""}
    </div>

    <div class="card">
      <div class="card-head"><h2><span class="sec-no">1</span> 신청서 <span class="chip">본부 업로드</span></h2></div>
      <ul class="list" id="list-application">${byKind("application").map((f) => fileRow(f, isSuper)).join("") || '<li class="empty">본부에서 업로드할 예정입니다.</li>'}</ul>
      ${isSuper ? uploader("application", "최종 선정 신청서 업로드") : ""}
    </div>

    <div class="card">
      <div class="card-head"><h2><span class="sec-no">2</span> 결과보고서 <span class="chip">[서식3]</span></h2><a class="btn sm" href="#/resources">서식 내려받기</a></div>
      <ul class="list">${byKind("report").map((f) => fileRow(f, editable)).join("") || '<li class="empty">아직 업로드하지 않았습니다.</li>'}</ul>
      ${editable ? uploader("report", "결과보고서 업로드 (PDF 권장)") : ""}
    </div>

    <div class="card">
      <div class="card-head"><h2><span class="sec-no">3</span> ${esc(PROGRAM.budgetLabel)} 집행 내역 · 영수증</h2>
        <span class="small muted">지원금 ${won(limit)}</span></div>
      <div class="table-scroll"><table class="grid budget">
        <thead><tr><th style="width:44px">#</th><th style="width:150px">사용일</th><th>내역(용도)</th><th style="width:170px">사용처</th><th style="width:140px" class="num">금액(원)</th><th style="width:220px">영수증</th><th style="width:60px"></th></tr></thead>
        <tbody id="bBody"></tbody>
      </table></div>
      ${editable ? `<div class="row" style="margin-top:10px"><button class="btn sm" id="bAdd">+ 항목 추가</button><span class="grow"></span>
        <span class="small muted" id="bDirty"></span><button class="btn primary" id="bSave">집행 내역 저장</button></div>` : ""}
      <div class="budget-sum">
        <div><div class="k">집행 합계</div><div class="v" id="bTotal"></div></div>
        <div><div class="k">지원금</div><div class="v">${won(limit)}</div></div>
        <div><div class="k" id="bRemainK">잔액</div><div class="v" id="bRemain"></div></div>
      </div>
      <div class="bar" id="bBar"><i></i></div>
      <div id="bNote"></div>
    </div>

    <div class="card">
      <div class="card-head"><h2><span class="sec-no">4</span> 기타 증빙 <span class="chip">선택</span></h2></div>
      <ul class="list">${byKind("other").map((f) => fileRow(f, editable)).join("") || '<li class="empty">없음</li>'}</ul>
      ${editable ? uploader("other", "기타 증빙 업로드 (수업 사진, 루브릭 결과 등)") : ""}
    </div>

    <div class="card">
      <h2><span class="sec-no">5</span> 최종 제출</h2>
      <ul class="checklist" id="checklist"></ul>
      <div id="shortWrap" hidden>
        <label for="shortReason">미집행 사유 (필수)</label>
        <textarea id="shortReason" placeholder="예: 학기 중 수강생 1인 휴학으로 AI 서비스 구독 인원이 줄어 잔액 발생">${esc(c.shortfallReason || "")}</textarea>
      </div>
      <div class="row end" style="margin-top:12px">
        ${c.submitted && !reviewLocked ? '<button class="btn danger" id="btnUnsubmit">제출 취소</button>' : ""}
        ${!c.submitted && !reviewLocked ? '<button class="btn primary lg" id="btnSubmit" style="margin:0">최종 제출</button>' : ""}
      </div>
    </div>

    ${role === "owner" || isSuper ? `
    <div class="card">
      <h2>담당자 지정 (대리 업로드)</h2>
      <p class="muted small">대학원생·학부생 등 한양 메일 주소를 등록하면 <b>이 교과목에 한해</b> 서류를 열람·업로드할 수 있습니다. 담당자는 다른 담당자를 지정할 수 없습니다.</p>
      <ul class="list">${(c.delegates || []).map((e) => `<li><span class="grow">${esc(e)}</span><button class="btn sm danger" data-undelegate="${esc(e)}">해제</button></li>`).join("") || '<li class="empty">지정된 담당자가 없습니다.</li>'}</ul>
      <div class="row" style="margin-top:10px"><input id="dEmail" class="grow" style="width:auto" placeholder="example@${esc(ALLOWED_DOMAIN)}"><button class="btn" id="dAdd">지정</button></div>
    </div>` : ""}

    <div class="card">
      <details ${caseDoc ? "" : ""}>
        <summary>우수사례 정리 (선택) ${caseDoc ? (caseDoc.published ? '<span class="chip ok">공개됨</span>' : '<span class="chip">작성됨 · 비공개</span>') : ""}</summary>
        <p class="muted small">내년 프로그램 운영에 참고할 수 있도록 운영 사례를 정리해 주세요. 최종관리자가 검토 후 우수사례로 공개할 수 있습니다.</p>
        <div id="caseForm">${CASE_FIELDS.map(([k, label]) => `
          <div class="case-field"><label for="cf-${k}">${esc(label)}</label>
            <textarea id="cf-${k}" rows="${k === "enrollment" || k === "shareable" ? 1 : 3}">${esc(caseDoc?.[k] || "")}</textarea></div>`).join("")}</div>
        <div class="row end"><button class="btn primary" id="caseSave">사례 저장</button></div>
      </details>
    </div>

    ${isSuper ? `
    <div class="card">
      <h2>본부 검토 <span class="chip info">최종관리자</span></h2>
      <div class="form-grid">
        <div><label>검토 상태</label><select id="rvStatus">${REVIEW.map((s) => `<option value="${s}" ${s === (c.reviewStatus || "") ? "selected" : ""}>${s || "(없음)"}</option>`).join("")}</select></div>
        <div style="grid-column: span 3"><label>메모 (보완요청 사유 등, 교수자에게 표시)</label><input id="rvNote" value="${esc(c.reviewNote || "")}"></div>
      </div>
      <p class="small muted">‘보완요청’으로 저장하면 제출 상태가 해제되어 교수자가 다시 수정·제출할 수 있습니다. ‘확인완료/지급완료’는 교수자 수정이 잠깁니다.</p>
      <div class="row end"><button class="btn primary" id="rvSave">검토 결과 저장</button></div>
      <details style="margin-top:16px"><summary>교과목 정보 수정</summary>
        <div class="form-grid" style="margin-top:10px">
          <div><label>교과목명</label><input id="eTitle" value="${esc(c.title)}"></div>
          <div><label>학과</label><input id="eDept" value="${esc(c.dept)}"></div>
          <div><label>교수명</label><input id="eProf" value="${esc(c.professor)}"></div>
          <div><label>교수 이메일(관리자)</label><input id="eOwner" value="${esc(c.ownerEmail)}"></div>
        </div>
        <div class="row end" style="margin-top:10px"><button class="btn danger" id="eDelete">교과목 삭제</button><button class="btn" id="eSave">정보 저장</button></div>
      </details>
    </div>` : ""}`;

  /* 업로드 위젯 */
  $$("[data-upload]").forEach((box) => {
    const kind = box.dataset.upload, inp = $("input[type=file]", box), btn = $("button", box), prog = $(".progress", box);
    btn.addEventListener("click", async () => {
      const list = Array.from(inp.files || []);
      if (!list.length) return toast("파일을 선택해 주세요.", true);
      btn.disabled = true;
      try {
        for (let i = 0; i < list.length; i++) {
          await uploadCourseFile(cid, kind, list[i], (p) => (prog.textContent = `${i + 1}/${list.length} · ${p}%`));
        }
        toast("업로드했습니다."); renderCourse(cid);
      } catch (e) { toast(errText(e), true); btn.disabled = false; prog.textContent = ""; }
    });
  });

  /* 파일 삭제 */
  $$("[data-del]").forEach((b) => b.addEventListener("click", async () => {
    const f = fileById(b.dataset.del);
    const used = B.items.some((x) => x.receiptFileId === f.id);
    if (!confirm(`"${f.name}" 파일을 삭제할까요?${used ? "\n(집행 내역에 연결된 영수증입니다. 연결도 함께 해제됩니다.)" : ""}`)) return;
    try {
      if (used) {
        B.items.forEach((x) => { if (x.receiptFileId === f.id) x.receiptFileId = ""; });
        await saveBudget(true);
      }
      await deleteDoc(doc(db, "courses", cid, "files", f.id));
      await deleteObject(ref(storage, f.path)).catch(() => {});
      toast("삭제했습니다."); renderCourse(cid);
    } catch (e) { toast(errText(e), true); }
  }));

  /* 집행 내역 표 */
  function renderBudget() {
    const tb = $("#bBody");
    if (!B.items.length) {
      tb.innerHTML = `<tr><td colspan="7" class="empty">${editable ? "‘+ 항목 추가’를 눌러 집행 내역을 입력하세요." : "입력된 집행 내역이 없습니다."}</td></tr>`;
    } else {
      tb.innerHTML = B.items.map((x, i) => {
        const f = x.receiptFileId && fileById(x.receiptFileId);
        const dis = editable ? "" : "disabled";
        return `<tr data-row="${x.id}">
          <td>${i + 1}</td>
          <td><input type="date" data-f="date" value="${esc(x.date || "")}" ${dis}></td>
          <td><input data-f="item" value="${esc(x.item || "")}" placeholder="예: AI 서비스 구독료(3개월)" ${dis}></td>
          <td><input data-f="vendor" value="${esc(x.vendor || "")}" placeholder="예: OpenAI" ${dis}></td>
          <td class="amt"><input data-f="amount" inputmode="numeric" value="${x.amount ? toNum(x.amount).toLocaleString("ko-KR") : ""}" placeholder="0" ${dis}></td>
          <td>${f ? `<button class="btn link small" data-open="${esc(f.path)}">${esc(f.name.length > 22 ? f.name.slice(0, 20) + "…" : f.name)}</button>` : '<span class="chip warn">미첨부</span>'}
            ${editable ? `<label class="btn sm" style="display:inline-flex;margin:0 0 0 4px;font-size:12px">${f ? "교체" : "첨부"}<input type="file" data-receipt hidden accept=".pdf,image/*"></label>` : ""}
            <span class="progress" data-p></span></td>
          <td>${editable ? '<button class="btn sm danger" data-rm title="행 삭제">✕</button>' : ""}</td>
        </tr>`;
      }).join("");
    }
    summarize();
  }
  function total() { return B.items.reduce((s, x) => s + toNum(x.amount), 0); }
  function summarize() {
    const t = total(), remain = limit - t;
    $("#bTotal").textContent = won(t);
    $("#bRemainK").textContent = remain >= 0 ? "잔액(미집행)" : "초과";
    $("#bRemain").textContent = won(Math.abs(remain));
    const bar = $("#bBar");
    bar.className = "bar" + (t > limit ? " over" : t < limit ? " under" : "");
    $("i", bar).style.width = Math.min(100, (t / limit) * 100) + "%";
    let note = "";
    if (t > limit) note = `<p class="note bad"><b>지원금을 ${won(t - limit)} 초과했습니다.</b> 지원금(${won(limit)}) 범위 안에서 정리해야 제출할 수 있습니다.</p>`;
    else if (t < limit) note = `<p class="note warn"><b>주의: 집행 합계가 지원금보다 ${won(limit - t)} 적습니다.</b> 미집행 잔액 처리(반납 등)는 본부 안내를 따르며, 최종 제출 시 <b>미집행 사유</b>를 입력해야 합니다.</p>`;
    else note = `<p class="note ok">지원금 ${won(limit)}을 모두 집행했습니다.</p>`;
    const missing = B.items.filter((x) => !x.receiptFileId).length;
    if (missing) note += `<p class="note warn">영수증이 첨부되지 않은 항목이 ${missing}건 있습니다.</p>`;
    $("#bNote").innerHTML = note;
    $("#shortWrap").hidden = !(t < limit) || reviewLocked;
    if ($("#bDirty")) $("#bDirty").textContent = B.dirty ? "저장하지 않은 변경 사항이 있습니다" : "";
    renderChecklist();
  }
  async function saveBudget(silent) {
    const items = B.items.map((x) => ({
      id: x.id, date: x.date || "", item: String(x.item || "").trim(), vendor: String(x.vendor || "").trim(),
      amount: toNum(x.amount), receiptFileId: x.receiptFileId || ""
    }));
    await updateDoc(doc(db, "courses", cid), { budgetItems: items, budgetUpdatedAt: serverTimestamp(), budgetUpdatedBy: S.email });
    B.dirty = false; summarize();
    if (!silent) toast("집행 내역을 저장했습니다.");
  }
  const tbody = $("#bBody");
  tbody.addEventListener("input", (ev) => {
    const tr = ev.target.closest("tr[data-row]"); if (!tr || !ev.target.dataset.f) return;
    const x = B.items.find((r) => r.id === tr.dataset.row);
    if (ev.target.dataset.f === "amount") {
      const n = toNum(ev.target.value); x.amount = n;
      ev.target.value = n ? n.toLocaleString("ko-KR") : "";
    } else x[ev.target.dataset.f] = ev.target.value;
    B.dirty = true; summarize();
  });
  tbody.addEventListener("click", (ev) => {
    const rm = ev.target.closest("[data-rm]"); if (!rm) return;
    const tr = rm.closest("tr[data-row]");
    if (!confirm("이 항목을 삭제할까요? (첨부한 영수증 파일은 남아 있습니다)")) return;
    B.items = B.items.filter((r) => r.id !== tr.dataset.row); B.dirty = true; renderBudget();
  });
  tbody.addEventListener("change", async (ev) => {
    if (!ev.target.matches("[data-receipt]")) return;
    const tr = ev.target.closest("tr[data-row]"), x = B.items.find((r) => r.id === tr.dataset.row);
    const file = ev.target.files[0]; if (!file) return;
    const p = $("[data-p]", tr);
    try {
      const fid = await uploadCourseFile(cid, "receipt", file, (v) => (p.textContent = v + "%"));
      x.receiptFileId = fid;
      await saveBudget(true);
      toast("영수증을 첨부하고 집행 내역을 저장했습니다.");
      renderCourse(cid);
    } catch (e) { p.textContent = ""; toast(errText(e), true); }
  });
  if ($("#bAdd")) $("#bAdd").addEventListener("click", () => {
    B.items.push({ id: uid(), date: "", item: "", vendor: "", amount: 0, receiptFileId: "" }); B.dirty = true; renderBudget();
    const rows = $$("tr[data-row]", tbody); $("input[data-f=date]", rows[rows.length - 1])?.focus();
  });
  if ($("#bSave")) $("#bSave").addEventListener("click", async (ev) => {
    const btn = ev.currentTarget; btn.disabled = true;
    try { await saveBudget(); } catch (e) { toast(errText(e), true); }
    btn.disabled = false;
  });
  window.onbeforeunload = () => (B.dirty ? true : undefined);

  /* 제출 체크리스트 */
  function checks() {
    const t = total();
    const out = [];
    out.push(byKind("report").length ? ["ok", "결과보고서 업로드"] : ["bad", "결과보고서를 업로드해 주세요."]);
    out.push(B.items.length ? ["ok", `집행 내역 ${B.items.length}건 입력`] : ["bad", "집행 내역을 1건 이상 입력해 주세요."]);
    const incomplete = B.items.filter((x) => !x.date || !String(x.item || "").trim() || !toNum(x.amount)).length;
    if (incomplete) out.push(["bad", `사용일·내역·금액이 비어 있는 항목이 ${incomplete}건 있습니다.`]);
    const missing = B.items.filter((x) => !x.receiptFileId).length;
    out.push(B.items.length && !missing ? ["ok", "모든 항목에 영수증 첨부"] : ["bad", `영수증 미첨부 ${missing}건`]);
    if (t > limit) out.push(["bad", `지원금 초과 (${won(t - limit)})`]);
    else if (t < limit) out.push(["warn", `지원금 미만 집행 (잔액 ${won(limit - t)}) — 미집행 사유 입력 필요`]);
    else out.push(["ok", `지원금 ${won(limit)} 전액 집행`]);
    if (B.dirty) out.push(["warn", "저장하지 않은 집행 내역 변경 사항은 제출 시 함께 저장됩니다."]);
    return out;
  }
  function renderChecklist() {
    const ic = { ok: "✓", bad: "✕", warn: "!" };
    $("#checklist").innerHTML = checks().map(([s, t]) => `<li class="${s}"><span class="ic">${ic[s]}</span><span>${esc(t)}</span></li>`).join("");
  }
  renderBudget();

  if ($("#btnSubmit")) $("#btnSubmit").addEventListener("click", async (ev) => {
    const list = checks();
    if (list.some(([s]) => s === "bad")) return toast("체크리스트의 ✕ 항목을 먼저 해결해 주세요.", true);
    const t = total();
    const reason = $("#shortReason").value.trim();
    if (t < limit && !reason) { $("#shortReason").focus(); return toast("미집행 사유를 입력해 주세요.", true); }
    const msg = t < limit
      ? `집행 합계 ${won(t)}로 지원금보다 ${won(limit - t)} 적습니다.\n미집행 잔액 처리는 본부 안내를 따릅니다.\n\n이대로 최종 제출할까요?`
      : "최종 제출할까요? 제출 후에는 ‘제출 취소’ 전까지 수정할 수 없습니다.";
    if (!confirm(msg)) return;
    const btn = ev.currentTarget; btn.disabled = true;
    try {
      const items = B.items.map((x) => ({ id: x.id, date: x.date || "", item: String(x.item || "").trim(), vendor: String(x.vendor || "").trim(), amount: toNum(x.amount), receiptFileId: x.receiptFileId || "" }));
      await updateDoc(doc(db, "courses", cid), {
        budgetItems: items, budgetUpdatedAt: serverTimestamp(), budgetUpdatedBy: S.email,
        submitted: true, submittedAt: serverTimestamp(), submittedBy: S.email, shortfallReason: t < limit ? reason : ""
      });
      B.dirty = false; toast("최종 제출했습니다."); renderCourse(cid);
    } catch (e) { toast(errText(e), true); btn.disabled = false; }
  });
  if ($("#btnUnsubmit")) $("#btnUnsubmit").addEventListener("click", async () => {
    if (!confirm("제출을 취소하고 다시 수정할까요? 수정 후 반드시 다시 ‘최종 제출’을 눌러야 합니다.")) return;
    try {
      await updateDoc(doc(db, "courses", cid), { submitted: false, submittedAt: null, submittedBy: S.email });
      toast("제출을 취소했습니다."); renderCourse(cid);
    } catch (e) { toast(errText(e), true); }
  });

  /* 담당자 지정 */
  if ($("#dAdd")) {
    $("#dAdd").addEventListener("click", async () => {
      const e = $("#dEmail").value.trim().toLowerCase();
      if (!isHyEmail(e)) return toast(`@${ALLOWED_DOMAIN} 주소를 입력해 주세요.`, true);
      if (e === c.ownerEmail) return toast("교수자 본인은 지정할 필요가 없습니다.", true);
      try { await updateDoc(doc(db, "courses", cid), { delegates: arrayUnion(e) }); toast("담당자를 지정했습니다."); renderCourse(cid); }
      catch (err) { toast(errText(err), true); }
    });
    $$("[data-undelegate]").forEach((b) => b.addEventListener("click", async () => {
      if (!confirm(`${b.dataset.undelegate} 담당자 지정을 해제할까요?`)) return;
      try { await updateDoc(doc(db, "courses", cid), { delegates: arrayRemove(b.dataset.undelegate) }); toast("해제했습니다."); renderCourse(cid); }
      catch (err) { toast(errText(err), true); }
    }));
  }

  /* 우수사례 저장 */
  $("#caseSave").addEventListener("click", async (ev) => {
    const data = { courseId: cid, term: c.term, title: c.title, dept: c.dept, professor: c.professor, updatedAt: serverTimestamp(), updatedBy: S.email };
    CASE_FIELDS.forEach(([k]) => (data[k] = $("#cf-" + k).value.trim()));
    data.published = caseDoc ? !!caseDoc.published : false;
    const btn = ev.currentTarget; btn.disabled = true;
    try { await setDoc(doc(db, "cases", cid), data); caseDoc = data; toast("사례를 저장했습니다."); }
    catch (e) { toast(errText(e), true); }
    btn.disabled = false;
  });

  /* 최종관리자: 검토·정보 수정 */
  if (isSuper) {
    $("#rvSave").addEventListener("click", async () => {
      const st = $("#rvStatus").value;
      const patch = { reviewStatus: st, reviewNote: $("#rvNote").value.trim(), reviewedAt: serverTimestamp(), reviewedBy: S.email };
      if (st === "보완요청") patch.submitted = false;
      try { await updateDoc(doc(db, "courses", cid), patch); toast("검토 결과를 저장했습니다."); renderCourse(cid); }
      catch (e) { toast(errText(e), true); }
    });
    $("#eSave").addEventListener("click", async () => {
      const owner = $("#eOwner").value.trim().toLowerCase();
      if (!isHyEmail(owner)) return toast(`교수 이메일은 @${ALLOWED_DOMAIN} 주소여야 합니다.`, true);
      try {
        await updateDoc(doc(db, "courses", cid), { title: $("#eTitle").value.trim(), dept: $("#eDept").value.trim(), professor: $("#eProf").value.trim(), ownerEmail: owner });
        toast("저장했습니다."); renderCourse(cid);
      } catch (e) { toast(errText(e), true); }
    });
    $("#eDelete").addEventListener("click", async () => {
      if (files.length) return toast("업로드된 파일이 있는 교과목은 삭제할 수 없습니다. 파일을 먼저 삭제해 주세요.", true);
      if (!confirm(`"${c.title}" 교과목을 삭제할까요?`)) return;
      try { await deleteDoc(doc(db, "courses", cid)); toast("삭제했습니다."); location.hash = "#/admin"; }
      catch (e) { toast(errText(e), true); }
    });
  }
}
function uploader(kind, label) {
  return `<div data-upload="${kind}" class="row" style="margin-top:12px;padding-top:12px;border-top:1px dashed var(--line)">
    <span class="small" style="font-weight:600">${esc(label)}</span>
    <input type="file" multiple class="grow" style="width:auto">
    <span class="progress"></span>
    <button class="btn primary sm">업로드</button>
  </div>`;
}

/* ───────────── 우수사례 ───────────── */
async function loadCases() {
  if (S.isSuper) {
    const s = await getDocs(collection(db, "cases"));
    return s.docs.map((x) => ({ id: x.id, ...x.data() }));
  }
  const s = await getDocs(query(collection(db, "cases"), where("published", "==", true)));
  return s.docs.map((x) => ({ id: x.id, ...x.data() }));
}
async function renderCases() {
  const list = (await loadCases()).sort((a, b) => String(b.term).localeCompare(String(a.term)) || String(a.title).localeCompare(String(b.title)));
  const terms = [...new Set(list.map((x) => x.term))];
  view().innerHTML = `
    <div class="page-head"><h1>우수사례</h1>
      <p class="muted">AiBL 운영 사례를 누적합니다. 다음 학기 신청과 수업 설계에 참고하세요.${S.isSuper ? " (최종관리자: 비공개 사례도 함께 보입니다)" : ""}</p></div>
    ${terms.length > 1 ? `<div class="toc">${["전체", ...terms].map((t) => `<a href="#" data-term="${esc(t)}">${esc(t)}</a>`).join("")}</div>` : ""}
    <div class="grid-2" id="caseGrid">${list.map((k) => `
      <a class="card course-card" href="#/case/${encodeURIComponent(k.id)}" data-t="${esc(k.term)}" style="margin:0">
        <div class="row between"><span class="chip">${esc(k.term)}</span>${k.published ? '<span class="chip ok">공개</span>' : '<span class="chip">비공개</span>'}</div>
        <h3 style="margin-top:8px">${esc(k.title)}</h3>
        <div class="muted small">${esc(k.dept)} · ${esc(k.professor)} 교수</div>
        <p class="small" style="margin:8px 0 0">${esc(String(k.feedback || k.outcomes || "").slice(0, 110))}${String(k.feedback || k.outcomes || "").length > 110 ? "…" : ""}</p>
      </a>`).join("")}</div>
    ${list.length ? "" : '<div class="card"><p class="empty">아직 공개된 우수사례가 없습니다. 2026-2학기 결과보고서 검토 후 등록될 예정입니다.</p></div>'}`;
  $$("[data-term]").forEach((a) => a.addEventListener("click", (ev) => {
    ev.preventDefault();
    $$("#caseGrid > a").forEach((c) => (c.hidden = a.dataset.term !== "전체" && c.dataset.t !== a.dataset.term));
  }));
}
async function renderCase(id) {
  const s = await getDoc(doc(db, "cases", id));
  if (!s.exists()) { view().innerHTML = '<div class="card"><p class="note bad">사례를 찾을 수 없습니다.</p></div>'; return; }
  const k = s.data();
  view().innerHTML = `
    <div class="crumbs"><a href="#/cases">우수사례</a> › ${esc(k.title)}</div>
    <div class="card">
      <div class="card-head"><div><span class="chip">${esc(k.term)}학기</span>
        <h1 style="margin:8px 0 2px">${esc(k.title)}</h1><div class="muted">${esc(k.dept)} · ${esc(k.professor)} 교수</div></div>
        ${S.isSuper ? `<div class="row">${k.published ? '<span class="chip ok">공개 중</span>' : '<span class="chip">비공개</span>'}
          <button class="btn sm ${k.published ? "danger" : "primary"}" id="pubToggle">${k.published ? "비공개로 전환" : "우수사례로 공개"}</button></div>` : ""}
      </div>
      ${CASE_FIELDS.filter(([f]) => k[f]).map(([f, label]) => `<div class="case-field"><h3>${esc(label)}</h3><p>${esc(k[f])}</p></div>`).join("") || '<p class="empty">작성된 내용이 없습니다.</p>'}
    </div>`;
  if ($("#pubToggle")) $("#pubToggle").addEventListener("click", async () => {
    try { await updateDoc(doc(db, "cases", id), { published: !k.published }); toast(k.published ? "비공개로 전환했습니다." : "공개했습니다."); renderCase(id); }
    catch (e) { toast(errText(e), true); }
  });
}

/* ───────────── 관리 (최종관리자) ───────────── */
async function renderAdmin() {
  const courses = await allCourses();
  const fileCounts = {};
  await Promise.all(courses.map(async (c) => {
    const s = await getDocs(collection(db, "courses", c.id, "files"));
    const n = { application: 0, report: 0, receipt: 0, other: 0 };
    s.docs.forEach((d) => { n[d.data().kind] = (n[d.data().kind] || 0) + 1; });
    fileCounts[c.id] = n;
  }));
  const roles = (await getDocs(collection(db, "roles"))).docs.map((x) => ({ id: x.id, ...x.data() }));
  const terms = [...new Set([PROGRAM.currentTerm, ...courses.map((c) => c.term)])].sort().reverse();
  const tot = (c) => (c.budgetItems || []).reduce((s, x) => s + toNum(x.amount), 0);
  const submittedN = courses.filter((c) => c.submitted || LOCKED_REVIEW.includes(c.reviewStatus)).length;

  view().innerHTML = `
    <div class="page-head"><h1>관리</h1><p class="muted">제출 현황 확인, 서류 점검, 지급 처리용 목록, 교과목·권한 관리</p></div>
    <div class="grid-3">
      <div class="card stat"><div class="k">선정 교과목</div><div class="v">${courses.length}개</div></div>
      <div class="card stat"><div class="k">최종 제출</div><div class="v">${submittedN} / ${courses.length}</div></div>
      <div class="card stat"><div class="k">${esc(PROGRAM.budgetLabel)} 집행 합계</div><div class="v">${won(courses.reduce((s, c) => s + tot(c), 0))}</div></div>
    </div>

    <div class="card">
      <div class="card-head"><h2>제출 현황</h2>
        <div class="row"><select id="tFilter" style="width:auto"><option value="">전체 학기</option>${terms.map((t) => `<option ${t === PROGRAM.currentTerm ? "selected" : ""}>${esc(t)}</option>`).join("")}</select>
        <button class="btn sm" id="csv">지급 처리용 CSV 내려받기</button></div></div>
      <div class="table-scroll"><table class="grid"><thead><tr>
        <th>학기</th><th>학수번호</th><th>교과목</th><th>학과</th><th>교수</th><th>담당자</th><th>신청서</th><th>보고서</th><th>영수증</th><th class="num">집행액</th><th>상태</th></tr></thead>
        <tbody id="adminRows"></tbody></table></div>
    </div>

    <div class="card">
      <h2>교과목 등록</h2>
      <div class="form-grid">
        <div><label>학기</label><input id="cTerm" value="${esc(PROGRAM.currentTerm)}"></div>
        <div><label>학수번호(수업번호)</label><input id="cNo"></div>
        <div><label>교과목명</label><input id="cTitle" value="연구실심화실습"></div>
        <div><label>학과</label><input id="cDept"></div>
        <div><label>교수명</label><input id="cProf"></div>
        <div><label>교수 이메일(관리자)</label><input id="cOwner" placeholder="@${esc(ALLOWED_DOMAIN)}"></div>
      </div>
      <div class="row end" style="margin-top:10px"><button class="btn primary" id="cAdd">등록</button></div>
      <details style="margin-top:14px"><summary>엑셀에서 붙여넣어 한꺼번에 등록</summary>
        <p class="small muted">엑셀에서 <b>학수번호 · 교과목명 · 학과 · 교수명 · 교수 이메일</b> 순서의 열을 복사해 붙여넣으세요. (한 줄에 한 과목, 학기는 위 입력값 사용, 같은 학기·학수번호는 덮어씀)</p>
        <textarea id="cBulk" rows="6" placeholder="12345&#9;연구실심화실습&#9;기계공학과&#9;홍길동&#9;gildong@${esc(ALLOWED_DOMAIN)}"></textarea>
        <div class="row end" style="margin-top:8px"><button class="btn" id="cBulkAdd">일괄 등록</button></div>
      </details>
    </div>

    <div class="card">
      <h2>최종관리자</h2>
      <p class="small muted">본부 실무 담당자를 지정합니다. 최종관리자는 모든 교과목의 서류 열람·업로드, 자료실 관리, 검토, 권한 관리를 할 수 있습니다. 본인 권한은 해제할 수 없습니다.</p>
      <ul class="list">${roles.filter((r) => r.role === "super").map((r) => `<li><span class="grow">${esc(r.id)}${r.name ? ` · ${esc(r.name)}` : ""}</span>
        ${r.id === S.email ? '<span class="chip info">나</span>' : `<button class="btn sm danger" data-unsuper="${esc(r.id)}">해제</button>`}</li>`).join("")}</ul>
      <div class="row" style="margin-top:10px"><input id="sEmail" class="grow" style="width:auto" placeholder="@${esc(ALLOWED_DOMAIN)}"><input id="sName" style="width:160px" placeholder="이름(선택)"><button class="btn" id="sAdd">추가</button></div>
      <p class="small muted" style="margin-top:12px">담당자(대학원생 등)는 각 교과목 화면의 ‘담당자 지정’에서 교과목별로 지정합니다. 교수자도 본인 교과목의 담당자를 직접 지정할 수 있습니다.</p>
    </div>`;

  function rows() {
    const t = $("#tFilter").value;
    return courses.filter((c) => !t || c.term === t);
  }
  const yes = (n, need) => (n ? `<span class="chip ok">${n}</span>` : `<span class="chip ${need ? "bad" : ""}">0</span>`);
  function drawRows() {
    const list = rows();
    $("#adminRows").innerHTML = list.map((c) => {
      const n = fileCounts[c.id] || {}, t = tot(c);
      const linked = (c.budgetItems || []).filter((x) => x.receiptFileId).length;
      return `<tr>
        <td>${esc(c.term)}</td><td>${esc(c.courseNo)}</td>
        <td><a href="#/course/${encodeURIComponent(c.id)}">${esc(c.title)}</a></td>
        <td>${esc(c.dept)}</td><td>${esc(c.professor)}</td><td class="small">${(c.delegates || []).length}명</td>
        <td>${yes(n.application)}</td><td>${yes(n.report, true)}</td>
        <td class="small">${linked}/${(c.budgetItems || []).length}건</td>
        <td class="num ${t > PROGRAM.budgetLimit ? "" : ""}">${won(t)}${t < PROGRAM.budgetLimit ? ' <span class="chip warn">미달</span>' : t > PROGRAM.budgetLimit ? ' <span class="chip bad">초과</span>' : ""}</td>
        <td>${statusChip(c)}</td></tr>`;
    }).join("") || '<tr><td colspan="11" class="empty">등록된 교과목이 없습니다.</td></tr>';
  }
  drawRows();
  $("#tFilter").addEventListener("change", drawRows);

  $("#csv").addEventListener("click", () => {
    const head = ["학기", "학수번호", "교과목명", "학과", "교수명", "교수이메일", "신청서", "결과보고서", "집행건수", "영수증첨부건수", "집행합계", "지원금", "잔액", "미집행사유", "최종제출", "제출일시", "검토상태", "검토메모"];
    const lines = rows().map((c) => {
      const n = fileCounts[c.id] || {}, t = tot(c);
      return [c.term, c.courseNo, c.title, c.dept, c.professor, c.ownerEmail, n.application || 0, n.report || 0,
        (c.budgetItems || []).length, (c.budgetItems || []).filter((x) => x.receiptFileId).length,
        t, PROGRAM.budgetLimit, PROGRAM.budgetLimit - t, c.shortfallReason || "", c.submitted ? "Y" : "N", fmtTs(c.submittedAt), c.reviewStatus || "", c.reviewNote || ""];
    });
    const cell = (v) => { const s = String(v ?? ""); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const csv = "﻿" + [head, ...lines].map((r) => r.map(cell).join(",")).join("\r\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    a.download = `AiBL_제출현황_${$("#tFilter").value || "전체"}_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });

  function courseData(term, no, title, dept, prof, owner) {
    term = String(term).trim(); no = String(no).trim(); owner = String(owner).trim().toLowerCase();
    if (!term || !no) throw new Error("학기와 학수번호는 필수입니다.");
    if (!/^[\w.-]+$/.test(term + no)) throw new Error(`학기·학수번호에는 영문·숫자·-·. 만 쓸 수 있습니다: ${term} ${no}`);
    if (!isHyEmail(owner)) throw new Error(`교수 이메일이 @${ALLOWED_DOMAIN} 주소가 아닙니다: ${owner || "(빈칸)"}`);
    return [`${term}_${no}`, { term, courseNo: no, title: String(title).trim(), dept: String(dept).trim(), professor: String(prof).trim(), ownerEmail: owner }];
  }
  async function upsert(batch, id, data) {
    const ex = courses.find((c) => c.id === id);
    if (ex) batch.update(doc(db, "courses", id), data);
    else batch.set(doc(db, "courses", id), { ...data, delegates: [], budgetItems: [], submitted: false, reviewStatus: "", createdAt: serverTimestamp(), createdBy: S.email });
  }
  $("#cAdd").addEventListener("click", async () => {
    try {
      const [id, data] = courseData($("#cTerm").value, $("#cNo").value, $("#cTitle").value, $("#cDept").value, $("#cProf").value, $("#cOwner").value);
      const b = writeBatch(db); await upsert(b, id, data); await b.commit();
      toast("등록했습니다."); renderAdmin();
    } catch (e) { toast(errText(e), true); }
  });
  $("#cBulkAdd").addEventListener("click", async () => {
    const lines = $("#cBulk").value.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (!lines.length) return toast("붙여넣은 내용이 없습니다.", true);
    try {
      const b = writeBatch(db);
      for (const l of lines) {
        const p = l.split("\t");
        if (p.length < 5) throw new Error("열이 5개가 아닌 줄이 있습니다: " + l);
        const [id, data] = courseData($("#cTerm").value, p[0], p[1], p[2], p[3], p[4]);
        await upsert(b, id, data);
      }
      await b.commit(); toast(`${lines.length}개 교과목을 등록했습니다.`); renderAdmin();
    } catch (e) { toast(errText(e), true); }
  });

  $("#sAdd").addEventListener("click", async () => {
    const e = $("#sEmail").value.trim().toLowerCase();
    if (!isHyEmail(e)) return toast(`@${ALLOWED_DOMAIN} 주소를 입력해 주세요.`, true);
    if (!confirm(`${e} 계정에 최종관리자(모든 권한)를 부여할까요?`)) return;
    try { await setDoc(doc(db, "roles", e), { role: "super", name: $("#sName").value.trim(), grantedBy: S.email, grantedAt: serverTimestamp() }); toast("추가했습니다."); renderAdmin(); }
    catch (err) { toast(errText(err), true); }
  });
  $$("[data-unsuper]").forEach((b) => b.addEventListener("click", async () => {
    if (!confirm(`${b.dataset.unsuper} 계정의 최종관리자 권한을 해제할까요?`)) return;
    try { await deleteDoc(doc(db, "roles", b.dataset.unsuper)); toast("해제했습니다."); renderAdmin(); }
    catch (err) { toast(errText(err), true); }
  }));
}
