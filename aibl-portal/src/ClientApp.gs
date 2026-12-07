/**
 * AiBL 관리 포털 — 화면 로직 (브라우저에서 실행되는 코드)
 *
 * 이 함수는 서버에서 실행되지 않습니다. Code.gs 의 clientCode() 가 이 함수의 소스 코드를
 * 그대로 브라우저로 보내고, Index.html 이 받아서 실행합니다.
 * (HTML 파일로 두면 구글이 큰 스크립트의 일부를 누락하는 문제가 있어 .gs 파일로 보관)
 * 데이터 읽기·쓰기와 권한 판정은 모두 서버(Code.gs)에서 합니다.
 */
function AIBL_CLIENT_APP_() {
"use strict";

/* ───────────── 공통 도구 ───────────── */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const won = (n) => (Number(n) || 0).toLocaleString("ko-KR") + "원";
const toNum = (v) => Number(String(v == null ? "" : v).replace(/[^\d]/g, "")) || 0;
const fmtTs = (s) => String(s || "").slice(0, 16).replace(/-/g, ".");
const fmtSize = (b) => (b > 1048576 ? (b / 1048576).toFixed(1) + "MB" : Math.max(1, Math.round(b / 1024)) + "KB");
const ext = (name) => (String(name).split(".").pop() || "").slice(0, 4).toUpperCase();
const uid = () => Math.random().toString(36).slice(2, 10);

let ME = null, P = null;
const isDomainEmail = (e) => new RegExp("^[^@\\s]+@" + ME.domain.replace(/\./g, "\\.") + "$").test(String(e).trim());

// 조회 결과는 브라우저에 잠깐(MEMO_MS) 보관해 같은 화면을 다시 열 때 바로 보여 줌.
// 저장·삭제 요청을 보내면 보관한 결과를 모두 버림.
const READS = ["me", "resources", "myCourses", "course", "cases", "caseDetail", "admin"];
const MEMO_MS = 60000;
const memo = new Map();
const BOOT = window.__BOOT || {};
if (BOOT.me) memo.set(JSON.stringify(["me"]), { t: Date.now(), v: BOOT.me });
if (BOOT.resources) memo.set(JSON.stringify(["resources"]), { t: Date.now(), v: BOOT.resources });
function call(action, ...args) {
  const read = READS.includes(action);
  const key = JSON.stringify([action, ...args]);
  if (read) {
    const m = memo.get(key);
    if (m && Date.now() - m.t < MEMO_MS) return Promise.resolve(structuredClone(m.v));
  } else if (action !== "download") {
    memo.clear();
  }
  return new Promise((res, rej) => google.script.run
    .withSuccessHandler((r) => {
      const v = r ? JSON.parse(r) : r;
      if (read) memo.set(key, { t: Date.now(), v: structuredClone(v) });
      res(v);
    })
    .withFailureHandler((e) => rej(e))
    .api(action, args));
}
function errText(e) {
  const m = (e && e.message) || String(e || "");
  return m.replace(/^Exception:\s*/, "").replace(/^Error:\s*/, "") || "오류가 발생했습니다.";
}
function toast(text, err) {
  const t = $("#toast");
  t.textContent = text; t.classList.toggle("err", !!err); t.classList.add("show");
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove("show"), 3600);
}
function readB64(file) {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result).split(",")[1] || "");
    r.onerror = () => rej(new Error("파일을 읽지 못했습니다."));
    r.readAsDataURL(file);
  });
}
function checkFile(file) {
  if (!file) throw new Error("파일을 선택해 주세요.");
  if (file.size > P.maxFileMB * 1048576) throw new Error(`파일은 ${P.maxFileMB}MB 이하만 올릴 수 있습니다: ${file.name}`);
  if (!file.size) throw new Error("빈 파일입니다: " + file.name);
}
async function fileMeta(file, extra) {
  checkFile(file);
  return Object.assign({ name: file.name, mimeType: file.type || "application/octet-stream", b64: await readB64(file) }, extra || {});
}
async function download(id, btn) {
  if (btn) btn.disabled = true;
  try {
    const f = await call("download", id);
    const bin = atob(f.b64), bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([bytes], { type: f.mimeType }));
    a.download = f.name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  } catch (e) { toast("파일을 열 수 없습니다. " + errText(e), true); }
  if (btn) btn.disabled = false;
}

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

/* ───────────── 시작 ───────────── */
async function loadMe() {
  ME = await call("me"); P = ME.program;
  $("#roleBadge").textContent = ME.role;
  $("#userEmail").textContent = ME.email;
  $("#navMy").hidden = !(ME.isSuper || ME.owned.length || ME.delegated.length);
  $("#navAdmin").hidden = !ME.isSuper;
}
async function start() {
  try {
    if (BOOT.error) throw new Error(BOOT.error);
    await loadMe();
  }
  catch (e) {
    $("#gateMsg").textContent = errText(e); $("#gateMsg").classList.add("err");
    return;
  }
  $("#gate").hidden = true; $("#view").hidden = false; $("#nav").hidden = false; $("#userBar").hidden = false;
  google.script.history.setChangeHandler((e) => render((e.state && e.state.path) || (e.location && e.location.hash) || ""));
  google.script.url.getLocation((l) => render((l && l.hash) || ""));
}

/* ───────────── 라우터 ───────────── */
let dirtyGuard = null;   // 저장하지 않은 변경이 있으면 이동 전에 확인
function go(path) {
  if (dirtyGuard && dirtyGuard() && !confirm("저장하지 않은 집행 내역 변경 사항이 있습니다. 이동할까요?")) return;
  google.script.history.push({ path }, null, path);
  render(path);
}
document.addEventListener("click", (ev) => {
  const a = ev.target.closest("[data-go]");
  if (a) { ev.preventDefault(); go(a.dataset.go); return; }
  const d = ev.target.closest("[data-dl]");
  if (d) { ev.preventDefault(); download(d.dataset.dl, d); }
});
window.addEventListener("beforeunload", (e) => { if (dirtyGuard && dirtyGuard()) { e.preventDefault(); e.returnValue = ""; } });

const view = () => $("#view");
async function render(path) {
  path = String(path || "").replace(/^#?\/?/, "");
  const [name, ...rest] = path.split("/");
  const arg = decodeURIComponent(rest.join("/"));
  dirtyGuard = null;
  $$("#nav a").forEach((a) => a.classList.toggle("on", a.dataset.route === (name === "course" ? "my" : name === "case" ? "cases" : name)));
  view().innerHTML = '<p class="muted">불러오는 중…</p>';
  window.scrollTo(0, 0);
  try {
    if (name === "guide") return renderGuide();
    if (name === "resources") return await renderResources();
    if (name === "my") return await renderMy();
    if (name === "course" && arg) return await renderCourse(arg);
    if (name === "cases") return await renderCases();
    if (name === "case" && arg) return await renderCase(arg);
    if (name === "admin" && ME.isSuper) return await renderAdmin();
    return await renderHome();
  } catch (e) {
    view().innerHTML = `<div class="card"><p class="note bad">${esc(errText(e))}</p></div>`;
  }
}
const reload = (path) => render(path);

/* ───────────── 홈 ───────────── */
function dday() {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const [y, m, d] = P.reportDeadline.split("-").map(Number);
  const diff = Math.round((new Date(y, m - 1, d) - today) / 86400000);
  return diff < 0 ? "마감" : diff === 0 ? "D-Day" : "D-" + diff;
}
function myCourses() {
  return [...ME.owned, ...ME.delegated.filter((c) => !ME.owned.find((o) => o.id === c.id))];
}
async function renderHome() {
  let notices = [];
  try { notices = (await call("resources")).slice(0, 5); } catch (e) { /* 목록 생략 */ }
  const mine = myCourses();
  view().innerHTML = `
    <div class="hero">
      <div>
        <h1>질문중심 AI 교육과정(AiBL) 관리 포털</h1>
        <p>${esc(P.name)} · ${esc(P.currentTerm)}학기 결과보고서·증빙서류 제출</p>
      </div>
      <div class="dday"><b>${dday()}</b><span>결과보고서 제출 기한 ${esc(P.reportDeadline.replace(/-/g, "."))}</span></div>
    </div>

    ${mine.length ? `
    <div class="card">
      <div class="card-head"><h2>내 교과목</h2><a class="btn sm" href="#" data-go="my">전체 보기</a></div>
      <div class="grid-2">${mine.map(courseCard).join("")}</div>
    </div>` : ""}

    ${ME.isSuper ? `<div class="note">최종관리자로 접속했습니다. <a href="#" data-go="admin">관리 화면</a>에서 제출 현황과 교과목·권한을 관리할 수 있습니다.</div><br>` : ""}

    <div class="grid-3">
      <a class="card course-card" href="#" data-go="guide"><h3>📘 가이드라인</h3><p class="muted small">AiBL 개념, 결과보고서 작성 방법, 증빙서류 목록과 제출 기한</p></a>
      <a class="card course-card" href="#" data-go="resources"><h3>📂 자료실</h3><p class="muted small">공문, 가이드라인, 서식(서식1~3) 내려받기</p></a>
      <a class="card course-card" href="#" data-go="cases"><h3>⭐ 우수사례</h3><p class="muted small">AiBL 운영 사례 — 다음 학기 신청 시 참고</p></a>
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
        <div class="card-head"><h2>최근 자료</h2><a class="btn sm" href="#" data-go="resources">자료실</a></div>
        ${notices.length ? `<ul class="list">${notices.map((n) => `
          <li><span class="chip info">${esc(n.category)}</span><span class="grow">${esc(n.title)}</span><span class="meta">${fmtTs(n.uploadedAt).slice(0, 10)}</span></li>`).join("")}</ul>`
          : '<p class="empty">등록된 자료가 없습니다.</p>'}
      </div>
    </div>

    <div class="card">
      <h2>내 권한</h2>
      <table class="kv">
        <tr><th>계정</th><td>${esc(ME.email)}</td></tr>
        <tr><th>권한</th><td><b>${esc(ME.role)}</b></td></tr>
        <tr><th>안내</th><td class="muted small">
          열람: 한양 계정이면 자료실·가이드라인·공개 우수사례 열람 ·
          담당자: 교수자·최종관리자가 지정한 교과목의 서류 대리 열람·업로드 ·
          관리자: 선정 교수자 — 본인 교과목 서류 열람·업로드, 담당자 지정 ·
          최종관리자: 모든 권한</td></tr>
        <tr><th>문의</th><td>${esc(P.contact)}</td></tr>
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
const total = (items) => (items || []).reduce((s, x) => s + toNum(x.amount), 0);
const numLabel = (c) => [c.courseNo ? "학수 " + c.courseNo : "", c.classNo ? "수업 " + c.classNo : ""].filter(String).join(" · ");
const bySection = (a, b) => String(b.term).localeCompare(String(a.term)) || String(a.courseNo).localeCompare(String(b.courseNo)) || String(a.classNo).localeCompare(String(b.classNo));
function courseCard(c) {
  const isDelegate = c.ownerEmail !== ME.email && (c.delegates || []).includes(ME.email);
  return `<a class="card course-card" href="#" data-go="course/${esc(encodeURIComponent(c.id))}" style="margin:0">
    <div class="row between"><span class="chip">${esc(c.term)} · ${esc(numLabel(c))}</span>${statusChip(c)}</div>
    <h3 style="margin-top:8px">${esc(c.title)}</h3>
    <div class="muted small">${esc(c.dept)} · ${esc(c.professor)} 교수 ${isDelegate ? '<span class="chip info">담당자</span>' : ""}</div>
    <div class="small" style="margin-top:6px">${esc(P.budgetLabel)} 집행 ${won(total(c.budgetItems))} / ${won(P.budgetLimit)}</div>
  </a>`;
}

/* ───────────── 가이드라인 ───────────── */
function renderGuide() {
  view().innerHTML = "";
  view().appendChild($("#tplGuide").content.cloneNode(true));
  $$(".toc a", view()).forEach((a) => a.addEventListener("click", (ev) => {
    ev.preventDefault(); const t = document.getElementById(a.getAttribute("href").slice(1)); if (t) t.scrollIntoView({ behavior: "smooth" });
  }));
}

/* ───────────── 자료실 ───────────── */
async function renderResources() {
  // 제목 가나다순, 숫자는 크기순 ([서식1] → [서식2] → … → [서식10])
  const items = (await call("resources")).sort((a, b) => String(a.title).localeCompare(String(b.title), "ko", { numeric: true }));
  view().innerHTML = `
    <div class="page-head"><h1>자료실</h1><p class="muted">공문, 가이드라인, 서식을 내려받을 수 있습니다.</p></div>
    ${ME.isSuper ? `
    <div class="card">
      <h2>자료 등록 <span class="chip info">최종관리자</span></h2>
      <div class="form-grid">
        <div><label>분류</label><select id="rCat">${RES_CATS.map((c) => `<option>${c}</option>`).join("")}</select></div>
        <div style="grid-column: span 2"><label>제목</label><input id="rTitle" placeholder="예: [서식3] 운영 결과보고서"></div>
        <div><label>파일 (${P.maxFileMB}MB 이하)</label><input type="file" id="rFile"></div>
      </div>
      <div style="margin-top:10px"><label>설명 (선택)</label><input id="rDesc" placeholder="예: 2026-2학기 결과보고서 제출용"></div>
      <div class="row end" style="margin-top:12px"><span class="progress" id="rProg"></span><button class="btn primary" id="rSave">등록</button></div>
    </div>` : ""}
    ${RES_CATS.map((cat) => {
      const list = items.filter((x) => x.category === cat);
      return `<div class="card"><h2>${cat}</h2>${list.length ? `<ul class="list">${list.map((r) => `
        <li><span class="file-icon">${esc(ext(r.fileName))}</span>
          <span class="grow"><b>${esc(r.title)}</b>${r.desc ? `<div class="small muted">${esc(r.desc)}</div>` : ""}
            <div class="meta">${esc(r.fileName)} · ${fmtSize(Number(r.size) || 0)} · ${fmtTs(r.uploadedAt)}</div></span>
          <button class="btn sm" data-dl="${esc(r.id)}">내려받기</button>
          ${ME.isSuper ? `<button class="btn sm danger" data-rdel="${esc(r.id)}">삭제</button>` : ""}
        </li>`).join("")}</ul>` : '<p class="empty">등록된 자료가 없습니다.</p>'}</div>`;
    }).join("")}`;

  if (!ME.isSuper) return;
  $("#rSave").addEventListener("click", async (ev) => {
    const btn = ev.currentTarget, title = $("#rTitle").value.trim();
    try {
      if (!title) throw new Error("제목을 입력해 주세요.");
      btn.disabled = true; $("#rProg").textContent = "업로드 중…";
      const meta = await fileMeta($("#rFile").files[0], { category: $("#rCat").value, title, desc: $("#rDesc").value.trim() });
      await call("uploadResource", meta);
      toast("등록했습니다."); reload("resources");
    } catch (e) { toast(errText(e), true); btn.disabled = false; $("#rProg").textContent = ""; }
  });
  $$("[data-rdel]").forEach((b) => b.addEventListener("click", async () => {
    const r = items.find((x) => x.id === b.dataset.rdel);
    if (!confirm(`"${r.title}" 자료를 삭제할까요?`)) return;
    try { await call("deleteResource", r.id); toast("삭제했습니다."); reload("resources"); }
    catch (e) { toast(errText(e), true); }
  }));
}

/* ───────────── 내 교과목 ───────────── */
async function renderMy() {
  await loadMe();
  const list = ME.isSuper ? await call("myCourses") : myCourses();
  list.sort(bySection);
  view().innerHTML = `
    <div class="page-head"><h1>제출하기</h1>
      <p class="muted">${ME.isSuper ? "모든 선정 교과목입니다." : "본인이 담당하는(또는 대리 업로드를 맡은) 교과목입니다."} 교과목을 눌러 서류를 제출하세요.</p></div>
    ${list.length ? `<div class="grid-2">${list.map(courseCard).join("")}</div>`
      : `<div class="card"><p class="empty">배정된 교과목이 없습니다. 선정 교수자인데 보이지 않으면 ${esc(P.contact)}로 문의해 주세요.</p></div>`}`;
}

/* ───────────── 교과목 상세 (제출 화면) ───────────── */
function fileRow(f, canDelete) {
  return `<li>
    <span class="file-icon">${esc(ext(f.name))}</span>
    <span class="grow"><button class="btn link" data-dl="${esc(f.id)}">${esc(f.name)}</button>
      <div class="meta">${fmtSize(Number(f.size) || 0)} · ${esc(f.uploadedBy)} · ${fmtTs(f.uploadedAt)}</div></span>
    ${canDelete ? `<button class="btn sm danger" data-del="${esc(f.id)}">삭제</button>` : ""}
  </li>`;
}
function uploader(kind, label) {
  return `<div data-upload="${kind}" class="row" style="margin-top:12px;padding-top:12px;border-top:1px dashed var(--line)">
    <span class="small" style="font-weight:600">${esc(label)}</span>
    <input type="file" multiple class="grow" style="width:auto">
    <span class="progress"></span>
    <button class="btn primary sm">업로드</button>
  </div>`;
}

async function renderCourse(cid) {
  const data = await call("course", cid);
  const c = data.course, role = data.role, files = data.files;
  let caseDoc = data.caseDoc;
  const isSuper = role === "super";
  const reviewLocked = LOCKED_REVIEW.includes(c.reviewStatus);
  const editable = isSuper || (!reviewLocked && !c.submitted);
  const byKind = (k) => files.filter((f) => f.kind === k);
  const fileById = (id) => files.find((f) => f.id === id);
  const B = { items: (c.budgetItems || []).map((x) => Object.assign({ id: uid() }, x)), dirty: false };
  const limit = P.budgetLimit;
  const here = "course/" + encodeURIComponent(cid);
  dirtyGuard = () => B.dirty;

  view().innerHTML = `
    <div class="crumbs"><a href="#" data-go="my">제출하기</a> › ${esc(c.title)}</div>
    <div class="card">
      <div class="card-head">
        <div><span class="chip">${esc(c.term)}학기 · ${esc(numLabel(c))}</span>
          <h1 style="margin:8px 0 2px">${esc(c.title)}</h1>
          <div class="muted">${esc(c.dept)} · ${esc(c.professor)} 교수 (${esc(c.ownerEmail)})</div></div>
        <div style="text-align:right">${statusChip(c)}
          <div class="small muted" style="margin-top:4px">내 권한: ${isSuper ? "최종관리자" : role === "owner" ? "관리자(교수자)" : "담당자(대리)"}</div></div>
      </div>
      ${c.submitted ? `<p class="note ok">${fmtTs(c.submittedAt)} ${esc(c.submittedBy || "")} 님이 최종 제출했습니다.${!isSuper && !reviewLocked ? " 수정하려면 아래 ‘제출 취소’를 누르세요." : ""}</p>` : ""}
      ${c.reviewStatus === "보완요청" ? `<p class="note bad"><b>본부 보완요청</b> ${esc(c.reviewNote || "")}</p>` : ""}
      ${c.reviewStatus && c.reviewStatus !== "보완요청" && c.reviewNote ? `<p class="note">본부 메모: ${esc(c.reviewNote)}</p>` : ""}
      ${!c.submitted && !reviewLocked ? `<p class="note warn">제출 기한: <b>${esc(P.reportDeadline.replace(/-/g, "."))}</b> (${dday()}) — 결과보고서·집행 내역·영수증을 모두 올린 뒤 맨 아래 ‘최종 제출’을 눌러 주세요.</p>` : ""}
    </div>

    <div class="card">
      <div class="card-head"><h2><span class="sec-no">1</span> 신청서 <span class="chip">본부 업로드</span></h2></div>
      <ul class="list" id="list-application">${byKind("application").map((f) => fileRow(f, isSuper)).join("") || '<li class="empty">본부에서 업로드할 예정입니다.</li>'}</ul>
      ${isSuper ? uploader("application", "최종 선정 신청서 업로드") : ""}
    </div>

    <div class="card">
      <div class="card-head"><h2><span class="sec-no">2</span> 결과보고서 <span class="chip">[서식3]</span></h2><a class="btn sm" href="#" data-go="resources">서식 내려받기</a></div>
      <ul class="list" id="list-report">${byKind("report").map((f) => fileRow(f, editable)).join("") || '<li class="empty">아직 업로드하지 않았습니다.</li>'}</ul>
      ${editable ? uploader("report", "결과보고서 업로드 (PDF 권장)") : ""}
    </div>

    <div class="card">
      <div class="card-head"><h2><span class="sec-no">3</span> ${esc(P.budgetLabel)} 집행 내역 · 영수증</h2>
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
        <textarea id="shortReason" placeholder="예: 학기 중 수강생 1인 휴학으로 AI 서비스 구독 인원이 줄어 잔액 발생" ${c.submitted || reviewLocked ? "disabled" : ""}>${esc(c.shortfallReason || "")}</textarea>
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
      <div class="row" style="margin-top:10px"><input id="dEmail" class="grow" style="width:auto" placeholder="example@${esc(ME.domain)}"><button class="btn" id="dAdd">지정</button></div>
    </div>` : ""}

    <div class="card">
      <details>
        <summary>우수사례 정리 (선택) ${caseDoc ? (caseDoc.published ? '<span class="chip ok">공개됨</span>' : '<span class="chip">작성됨 · 비공개</span>') : ""}</summary>
        <p class="muted small">내년 프로그램 운영에 참고할 수 있도록 운영 사례를 정리해 주세요. 최종관리자가 검토 후 우수사례로 공개할 수 있습니다.</p>
        <div id="caseForm">${CASE_FIELDS.map(([k, label]) => `
          <div class="case-field"><label for="cf-${k}">${esc(label)}</label>
            <textarea id="cf-${k}" rows="${k === "enrollment" || k === "shareable" ? 1 : 3}">${esc((caseDoc && caseDoc[k]) || "")}</textarea></div>`).join("")}</div>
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
          <div><label>학수번호</label><input id="eCourseNo" value="${esc(c.courseNo)}"></div>
          <div><label>수업번호(분반)</label><input id="eClassNo" value="${esc(c.classNo)}"></div>
          <div><label>교과목명</label><input id="eTitle" value="${esc(c.title)}"></div>
          <div><label>학과</label><input id="eDept" value="${esc(c.dept)}"></div>
          <div><label>교수명</label><input id="eProf" value="${esc(c.professor)}"></div>
          <div><label>교수 이메일(관리자)</label><input id="eOwner" value="${esc(c.ownerEmail)}"></div>
        </div>
        <div class="row end" style="margin-top:10px"><button class="btn danger" id="eDelete">교과목 삭제</button><button class="btn" id="eSave">정보 저장</button></div>
      </details>
    </div>` : ""}`;

  /* 업로드 */
  $$("[data-upload]").forEach((box) => {
    const kind = box.dataset.upload, inp = $("input[type=file]", box), btn = $("button", box), prog = $(".progress", box);
    btn.addEventListener("click", async () => {
      const list = Array.from(inp.files || []);
      if (!list.length) return toast("파일을 선택해 주세요.", true);
      btn.disabled = true;
      try {
        for (let i = 0; i < list.length; i++) {
          prog.textContent = `업로드 중… ${i + 1}/${list.length}`;
          await call("uploadCourseFile", cid, await fileMeta(list[i], { kind }));
        }
        toast("업로드했습니다."); B.dirty = false; reload(here);
      } catch (e) { toast(errText(e), true); btn.disabled = false; prog.textContent = ""; }
    });
  });

  /* 파일 삭제 */
  $$("[data-del]").forEach((b) => b.addEventListener("click", async () => {
    const f = fileById(b.dataset.del);
    const used = B.items.some((x) => x.receiptFileId === f.id);
    if (!confirm(`"${f.name}" 파일을 삭제할까요?${used ? "\n(집행 내역에 연결된 영수증입니다. 연결도 함께 해제됩니다.)" : ""}`)) return;
    try { await call("deleteCourseFile", cid, f.id); toast("삭제했습니다."); B.dirty = false; reload(here); }
    catch (e) { toast(errText(e), true); }
  }));

  /* 집행 내역 표 */
  const tbody = $("#bBody");
  function renderBudget() {
    if (!B.items.length) {
      tbody.innerHTML = `<tr><td colspan="7" class="empty">${editable ? "‘+ 항목 추가’를 눌러 집행 내역을 입력하세요." : "입력된 집행 내역이 없습니다."}</td></tr>`;
    } else {
      tbody.innerHTML = B.items.map((x, i) => {
        const f = x.receiptFileId && fileById(x.receiptFileId);
        const dis = editable ? "" : "disabled";
        return `<tr data-row="${esc(x.id)}">
          <td>${i + 1}</td>
          <td><input type="date" data-f="date" value="${esc(x.date || "")}" ${dis}></td>
          <td><input data-f="item" value="${esc(x.item || "")}" placeholder="예: AI 서비스 구독료(3개월)" ${dis}></td>
          <td><input data-f="vendor" value="${esc(x.vendor || "")}" placeholder="예: OpenAI" ${dis}></td>
          <td class="amt"><input data-f="amount" inputmode="numeric" value="${x.amount ? toNum(x.amount).toLocaleString("ko-KR") : ""}" placeholder="0" ${dis}></td>
          <td>${f ? `<button class="btn link small" data-dl="${esc(f.id)}">${esc(f.name.length > 22 ? f.name.slice(0, 20) + "…" : f.name)}</button>` : '<span class="chip warn">미첨부</span>'}
            ${editable ? `<label class="btn sm" style="display:inline-flex;margin:0 0 0 4px;font-size:12px">${f ? "교체" : "첨부"}<input type="file" data-receipt hidden accept=".pdf,image/*"></label>` : ""}
            <span class="progress" data-p></span></td>
          <td>${editable ? '<button class="btn sm danger" data-rm title="행 삭제">✕</button>' : ""}</td>
        </tr>`;
      }).join("");
    }
    summarize();
  }
  function summarize() {
    const t = total(B.items), remain = limit - t;
    $("#bTotal").textContent = won(t);
    $("#bRemainK").textContent = remain >= 0 ? "잔액(미집행)" : "초과";
    $("#bRemain").textContent = won(Math.abs(remain));
    const bar = $("#bBar");
    bar.className = "bar" + (t < limit ? " under" : "");
    $("i", bar).style.width = Math.min(100, (t / limit) * 100) + "%";
    let note = "";
    if (t > limit) note = `<p class="note ok">지원금 ${won(limit)}을 모두 집행했습니다. (초과 ${won(t - limit)} · 초과해도 제출할 수 있습니다)</p>`;
    else if (t < limit) note = `<p class="note warn"><b>주의: 집행 합계가 지원금보다 ${won(limit - t)} 적습니다.</b> 미집행 잔액 처리(반납 등)는 본부 안내를 따르며, 최종 제출 시 <b>미집행 사유</b>를 입력해야 합니다.</p>`;
    else note = `<p class="note ok">지원금 ${won(limit)}을 모두 집행했습니다.</p>`;
    const missing = B.items.filter((x) => !x.receiptFileId).length;
    if (missing) note += `<p class="note warn">영수증이 첨부되지 않은 항목이 ${missing}건 있습니다.</p>`;
    $("#bNote").innerHTML = note;
    $("#shortWrap").hidden = !(t < limit) || (reviewLocked && !c.shortfallReason);
    if ($("#bDirty")) $("#bDirty").textContent = B.dirty ? "저장하지 않은 변경 사항이 있습니다" : "";
    renderChecklist();
  }
  async function saveBudget(silent) {
    await call("saveBudget", cid, B.items);
    B.dirty = false; summarize();
    if (!silent) toast("집행 내역을 저장했습니다.");
  }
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
      p.textContent = "업로드 중…";
      x.receiptFileId = await call("uploadCourseFile", cid, await fileMeta(file, { kind: "receipt" }));
      await call("saveBudget", cid, B.items);
      B.dirty = false;
      toast("영수증을 첨부하고 집행 내역을 저장했습니다.");
      reload(here);
    } catch (e) { p.textContent = ""; toast(errText(e), true); }
  });
  if ($("#bAdd")) $("#bAdd").addEventListener("click", () => {
    B.items.push({ id: uid(), date: "", item: "", vendor: "", amount: 0, receiptFileId: "" }); B.dirty = true; renderBudget();
    const rows = $$("tr[data-row]", tbody); const inp = rows.length && $("input[data-f=date]", rows[rows.length - 1]); if (inp) inp.focus();
  });
  if ($("#bSave")) $("#bSave").addEventListener("click", async (ev) => {
    const btn = ev.currentTarget; btn.disabled = true;
    try { await saveBudget(); } catch (e) { toast(errText(e), true); }
    btn.disabled = false;
  });

  /* 제출 체크리스트 (서버에서도 같은 기준으로 다시 검사함) */
  function checks() {
    const t = total(B.items), out = [];
    out.push(byKind("report").length ? ["ok", "결과보고서 업로드"] : ["bad", "결과보고서를 업로드해 주세요."]);
    out.push(B.items.length ? ["ok", `집행 내역 ${B.items.length}건 입력`] : ["bad", "집행 내역을 1건 이상 입력해 주세요."]);
    const incomplete = B.items.filter((x) => !x.date || !String(x.item || "").trim() || !toNum(x.amount)).length;
    if (incomplete) out.push(["bad", `사용일·내역·금액이 비어 있는 항목이 ${incomplete}건 있습니다.`]);
    const missing = B.items.filter((x) => !x.receiptFileId).length;
    out.push(B.items.length && !missing ? ["ok", "모든 항목에 영수증 첨부"] : ["bad", `영수증 미첨부 ${missing}건`]);
    if (t > limit) out.push(["ok", `지원금 ${won(limit)} 전액 집행 (초과 ${won(t - limit)})`]);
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
    if (checks().some(([s]) => s === "bad")) return toast("체크리스트의 ✕ 항목을 먼저 해결해 주세요.", true);
    const t = total(B.items), reason = $("#shortReason").value.trim();
    if (t < limit && !reason) { $("#shortReason").focus(); return toast("미집행 사유를 입력해 주세요.", true); }
    const msg = t < limit
      ? `집행 합계 ${won(t)}로 지원금보다 ${won(limit - t)} 적습니다.\n미집행 잔액 처리는 본부 안내를 따릅니다.\n\n이대로 최종 제출할까요?`
      : "최종 제출할까요? 제출 후에는 ‘제출 취소’ 전까지 수정할 수 없습니다.";
    if (!confirm(msg)) return;
    const btn = ev.currentTarget; btn.disabled = true;
    try {
      await call("submit", cid, B.items, reason);
      B.dirty = false; toast("최종 제출했습니다."); await loadMe(); reload(here);
    } catch (e) { toast(errText(e), true); btn.disabled = false; }
  });
  if ($("#btnUnsubmit")) $("#btnUnsubmit").addEventListener("click", async () => {
    if (!confirm("제출을 취소하고 다시 수정할까요? 수정 후 반드시 다시 ‘최종 제출’을 눌러야 합니다.")) return;
    try { await call("unsubmit", cid); toast("제출을 취소했습니다."); reload(here); }
    catch (e) { toast(errText(e), true); }
  });

  /* 담당자 지정 */
  if ($("#dAdd")) {
    $("#dAdd").addEventListener("click", async () => {
      const e = $("#dEmail").value.trim().toLowerCase();
      if (!isDomainEmail(e)) return toast(`@${ME.domain} 주소를 입력해 주세요.`, true);
      try { await call("addDelegate", cid, e); toast("담당자를 지정했습니다."); reload(here); }
      catch (err) { toast(errText(err), true); }
    });
    $$("[data-undelegate]").forEach((b) => b.addEventListener("click", async () => {
      if (!confirm(`${b.dataset.undelegate} 담당자 지정을 해제할까요?`)) return;
      try { await call("removeDelegate", cid, b.dataset.undelegate); toast("해제했습니다."); reload(here); }
      catch (err) { toast(errText(err), true); }
    }));
  }

  /* 우수사례 */
  $("#caseSave").addEventListener("click", async (ev) => {
    const fields = {};
    CASE_FIELDS.forEach(([k]) => (fields[k] = $("#cf-" + k).value.trim()));
    const btn = ev.currentTarget; btn.disabled = true;
    try { await call("saveCase", cid, fields); toast("사례를 저장했습니다."); }
    catch (e) { toast(errText(e), true); }
    btn.disabled = false;
  });

  /* 최종관리자: 검토·정보 수정 */
  if (isSuper) {
    $("#rvSave").addEventListener("click", async () => {
      try { await call("review", cid, $("#rvStatus").value, $("#rvNote").value.trim()); toast("검토 결과를 저장했습니다."); reload(here); }
      catch (e) { toast(errText(e), true); }
    });
    $("#eSave").addEventListener("click", async () => {
      try {
        await call("updateCourse", cid, { courseNo: $("#eCourseNo").value, classNo: $("#eClassNo").value, title: $("#eTitle").value, dept: $("#eDept").value, professor: $("#eProf").value, ownerEmail: $("#eOwner").value });
        toast("저장했습니다."); reload(here);
      } catch (e) { toast(errText(e), true); }
    });
    $("#eDelete").addEventListener("click", async () => {
      if (!confirm(`"${c.title}" 교과목을 삭제할까요?`)) return;
      try { await call("deleteCourse", cid); toast("삭제했습니다."); go("admin"); }
      catch (e) { toast(errText(e), true); }
    });
  }
}

/* ───────────── 우수사례 ───────────── */
async function renderCases() {
  const list = (await call("cases")).sort((a, b) => String(b.term).localeCompare(String(a.term)) || String(a.title).localeCompare(String(b.title)));
  const terms = [...new Set(list.map((x) => x.term))];
  const preview = (k) => String(k.feedback || k.outcomes || "");
  view().innerHTML = `
    <div class="page-head"><h1>우수사례</h1>
      <p class="muted">AiBL 운영 사례를 누적합니다. 다음 학기 신청과 수업 설계에 참고하세요.${ME.isSuper ? " (최종관리자: 비공개 사례도 함께 보입니다)" : ""}</p></div>
    ${terms.length > 1 ? `<div class="toc">${["전체", ...terms].map((t) => `<a href="#" data-term="${esc(t)}">${esc(t)}</a>`).join("")}</div>` : ""}
    <div class="grid-2" id="caseGrid">${list.map((k) => `
      <a class="card course-card" href="#" data-go="case/${esc(encodeURIComponent(k.courseId))}" data-t="${esc(k.term)}" style="margin:0">
        <div class="row between"><span class="chip">${esc(k.term)}</span>${k.published ? '<span class="chip ok">공개</span>' : '<span class="chip">비공개</span>'}</div>
        <h3 style="margin-top:8px">${esc(k.title)}</h3>
        <div class="muted small">${esc(k.dept)} · ${esc(k.professor)} 교수</div>
        <p class="small" style="margin:8px 0 0">${esc(preview(k).slice(0, 110))}${preview(k).length > 110 ? "…" : ""}</p>
      </a>`).join("")}</div>
    ${list.length ? "" : '<div class="card"><p class="empty">아직 공개된 우수사례가 없습니다. 2026-2학기 결과보고서 검토 후 등록될 예정입니다.</p></div>'}`;
  $$("[data-term]").forEach((a) => a.addEventListener("click", (ev) => {
    ev.preventDefault();
    $$("#caseGrid > a").forEach((c) => (c.hidden = a.dataset.term !== "전체" && c.dataset.t !== a.dataset.term));
  }));
}
async function renderCase(id) {
  const k = await call("caseDetail", id);
  view().innerHTML = `
    <div class="crumbs"><a href="#" data-go="cases">우수사례</a> › ${esc(k.title)}</div>
    <div class="card">
      <div class="card-head"><div><span class="chip">${esc(k.term)}학기</span>
        <h1 style="margin:8px 0 2px">${esc(k.title)}</h1><div class="muted">${esc(k.dept)} · ${esc(k.professor)} 교수</div></div>
        ${ME.isSuper ? `<div class="row">${k.published ? '<span class="chip ok">공개 중</span>' : '<span class="chip">비공개</span>'}
          <button class="btn sm ${k.published ? "danger" : "primary"}" id="pubToggle">${k.published ? "비공개로 전환" : "우수사례로 공개"}</button></div>` : ""}
      </div>
      ${CASE_FIELDS.filter(([f]) => k[f]).map(([f, label]) => `<div class="case-field"><h3>${esc(label)}</h3><p>${esc(k[f])}</p></div>`).join("") || '<p class="empty">작성된 내용이 없습니다.</p>'}
    </div>`;
  if ($("#pubToggle")) $("#pubToggle").addEventListener("click", async () => {
    try { await call("setCasePublished", id, !k.published); toast(k.published ? "비공개로 전환했습니다." : "공개했습니다."); reload("case/" + encodeURIComponent(id)); }
    catch (e) { toast(errText(e), true); }
  });
}

/* ───────────── 관리 (최종관리자) ───────────── */
async function renderAdmin() {
  const d = await call("admin");
  const courses = d.courses.sort(bySection);
  const counts = d.counts;
  const terms = [...new Set([P.currentTerm, ...courses.map((c) => c.term)])].sort().reverse();
  const submittedN = courses.filter((c) => c.submitted || LOCKED_REVIEW.includes(c.reviewStatus)).length;

  view().innerHTML = `
    <div class="page-head"><h1>관리</h1><p class="muted">제출 현황 확인, 서류 점검, 지급 처리용 목록, 교과목·권한 관리
      ${d.sheetUrl ? ` · <a href="${esc(d.sheetUrl)}" target="_blank" rel="noopener">데이터 시트 열기</a>` : ""}
      ${d.folderUrl ? ` · <a href="${esc(d.folderUrl)}" target="_blank" rel="noopener">파일 폴더 열기</a>` : ""}</p></div>
    <div class="grid-3">
      <div class="card stat"><div class="k">선정 교과목</div><div class="v">${courses.length}개</div></div>
      <div class="card stat"><div class="k">최종 제출</div><div class="v">${submittedN} / ${courses.length}</div></div>
      <div class="card stat"><div class="k">${esc(P.budgetLabel)} 집행 합계</div><div class="v">${won(courses.reduce((s, c) => s + total(c.budgetItems), 0))}</div></div>
    </div>

    <div class="card">
      <div class="card-head"><h2>제출 현황</h2>
        <div class="row"><select id="tFilter" style="width:auto"><option value="">전체 학기</option>${terms.map((t) => `<option ${t === P.currentTerm ? "selected" : ""}>${esc(t)}</option>`).join("")}</select>
        <button class="btn sm" id="csv">지급 처리용 CSV 내려받기</button></div></div>
      <div class="table-scroll"><table class="grid"><thead><tr>
        <th>학기</th><th>학수번호</th><th>수업번호</th><th>교과목</th><th>학과</th><th>교수</th><th>담당자</th><th>신청서</th><th>보고서</th><th>영수증</th><th class="num">집행액</th><th>상태</th></tr></thead>
        <tbody id="adminRows"></tbody></table></div>
    </div>

    <div class="card">
      <h2>교과목 등록</h2>
      <div class="form-grid">
        <div><label>학기</label><input id="cTerm" value="${esc(P.currentTerm)}"></div>
        <div><label>학수번호</label><input id="cNo" placeholder="예: ABC3001"></div>
        <div><label>수업번호(분반 구분)</label><input id="cClass" placeholder="예: 10001"></div>
        <div><label>교과목명</label><input id="cTitle" value="연구실심화실습"></div>
        <div><label>학과</label><input id="cDept"></div>
        <div><label>교수명</label><input id="cProf"></div>
        <div><label>교수 이메일(관리자)</label><input id="cOwner" placeholder="@${esc(ME.domain)}"></div>
      </div>
      <div class="row end" style="margin-top:10px"><button class="btn primary" id="cAdd">등록</button></div>
      <details style="margin-top:14px"><summary>엑셀에서 붙여넣어 한꺼번에 등록</summary>
        <p class="small muted">엑셀에서 <b>학수번호 · 수업번호 · 교과목명 · 학과 · 교수명 · 교수 이메일</b> 순서의 열(6개)을 복사해 붙여넣으세요. (한 줄에 한 분반, 학기는 위 입력값 사용, 같은 학기·수업번호는 정보를 덮어씀)</p>
        <textarea id="cBulk" rows="6" placeholder="ABC3001&#9;10001&#9;연구실심화실습&#9;기계공학과&#9;홍길동&#9;gildong@${esc(ME.domain)}"></textarea>
        <div class="row end" style="margin-top:8px"><button class="btn" id="cBulkAdd">일괄 등록</button></div>
      </details>
    </div>

    <div class="card">
      <h2>최종관리자</h2>
      <p class="small muted">본부 실무 담당자를 지정합니다. 최종관리자는 모든 교과목의 서류 열람·업로드, 자료실 관리, 검토, 권한 관리를 할 수 있습니다. 본인 권한은 해제할 수 없습니다.</p>
      <ul class="list">${d.roles.map((r) => `<li><span class="grow">${esc(r.email)}${r.name ? ` · ${esc(r.name)}` : ""}</span>
        ${r.email.toLowerCase() === ME.email ? '<span class="chip info">나</span>' : `<button class="btn sm danger" data-unsuper="${esc(r.email)}">해제</button>`}</li>`).join("")}</ul>
      <div class="row" style="margin-top:10px"><input id="sEmail" class="grow" style="width:auto" placeholder="@${esc(ME.domain)}"><input id="sName" style="width:160px" placeholder="이름(선택)"><button class="btn" id="sAdd">추가</button></div>
      <p class="small muted" style="margin-top:12px">담당자(대학원생 등)는 각 교과목 화면의 ‘담당자 지정’에서 교과목별로 지정합니다. 교수자도 본인 교과목의 담당자를 직접 지정할 수 있습니다.</p>
    </div>`;

  const rows = () => { const t = $("#tFilter").value; return courses.filter((c) => !t || c.term === t); };
  const cnt = (n, need) => (n ? `<span class="chip ok">${n}</span>` : `<span class="chip ${need ? "bad" : ""}">0</span>`);
  function drawRows() {
    $("#adminRows").innerHTML = rows().map((c) => {
      const n = counts[c.id] || {}, t = total(c.budgetItems), items = c.budgetItems || [];
      return `<tr>
        <td>${esc(c.term)}</td><td>${esc(c.courseNo)}</td><td>${esc(c.classNo) || '<span class="chip bad">없음</span>'}</td>
        <td><a href="#" data-go="course/${esc(encodeURIComponent(c.id))}">${esc(c.title)}</a></td>
        <td>${esc(c.dept)}</td><td>${esc(c.professor)}</td><td class="small">${(c.delegates || []).length}명</td>
        <td>${cnt(n.application)}</td><td>${cnt(n.report, true)}</td>
        <td class="small">${items.filter((x) => x.receiptFileId).length}/${items.length}건</td>
        <td class="num">${won(t)}${t < P.budgetLimit ? ' <span class="chip warn">미달</span>' : t > P.budgetLimit ? ' <span class="chip info">초과</span>' : ""}</td>
        <td>${statusChip(c)}</td></tr>`;
    }).join("") || '<tr><td colspan="12" class="empty">등록된 교과목이 없습니다.</td></tr>';
  }
  drawRows();
  $("#tFilter").addEventListener("change", drawRows);

  $("#csv").addEventListener("click", () => {
    const head = ["학기", "학수번호", "수업번호", "교과목명", "학과", "교수명", "교수이메일", "신청서", "결과보고서", "집행건수", "영수증첨부건수", "집행합계", "지원금", "잔액", "미집행사유", "최종제출", "제출일시", "검토상태", "검토메모"];
    const lines = rows().map((c) => {
      const n = counts[c.id] || {}, t = total(c.budgetItems), items = c.budgetItems || [];
      return [c.term, c.courseNo, c.classNo, c.title, c.dept, c.professor, c.ownerEmail, n.application || 0, n.report || 0,
        items.length, items.filter((x) => x.receiptFileId).length, t, P.budgetLimit, P.budgetLimit - t,
        c.shortfallReason || "", c.submitted ? "Y" : "N", c.submittedAt || "", c.reviewStatus || "", c.reviewNote || ""];
    });
    const cell = (v) => { const s = String(v == null ? "" : v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const csv = "\ufeff" + [head, ...lines].map((r) => r.map(cell).join(",")).join("\r\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    a.download = `AiBL_제출현황_${$("#tFilter").value || "전체"}.csv`;
    document.body.appendChild(a); a.click(); a.remove();
  });

  $("#cAdd").addEventListener("click", async () => {
    try {
      await call("upsertCourses", [{ term: $("#cTerm").value, courseNo: $("#cNo").value, classNo: $("#cClass").value, title: $("#cTitle").value, dept: $("#cDept").value, professor: $("#cProf").value, ownerEmail: $("#cOwner").value }]);
      toast("등록했습니다."); reload("admin");
    } catch (e) { toast(errText(e), true); }
  });
  $("#cBulkAdd").addEventListener("click", async () => {
    const lines = $("#cBulk").value.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (!lines.length) return toast("붙여넣은 내용이 없습니다.", true);
    const bad = lines.find((l) => l.split("\t").length < 6);
    if (bad) return toast("열이 6개(학수번호·수업번호·교과목명·학과·교수명·이메일)가 아닌 줄이 있습니다: " + bad, true);
    try {
      const n = await call("upsertCourses", lines.map((l) => {
        const p = l.split("\t");
        return { term: $("#cTerm").value, courseNo: p[0], classNo: p[1], title: p[2], dept: p[3], professor: p[4], ownerEmail: p[5] };
      }));
      toast(`${n}개 교과목을 등록했습니다.`); reload("admin");
    } catch (e) { toast(errText(e), true); }
  });

  $("#sAdd").addEventListener("click", async () => {
    const e = $("#sEmail").value.trim().toLowerCase();
    if (!isDomainEmail(e)) return toast(`@${ME.domain} 주소를 입력해 주세요.`, true);
    if (!confirm(`${e} 계정에 최종관리자(모든 권한)를 부여할까요?`)) return;
    try { await call("addSuper", e, $("#sName").value.trim()); toast("추가했습니다."); reload("admin"); }
    catch (err) { toast(errText(err), true); }
  });
  $$("[data-unsuper]").forEach((b) => b.addEventListener("click", async () => {
    if (!confirm(`${b.dataset.unsuper} 계정의 최종관리자 권한을 해제할까요?`)) return;
    try { await call("removeSuper", b.dataset.unsuper); toast("해제했습니다."); reload("admin"); }
    catch (err) { toast(errText(err), true); }
  }));
}

start();
}
