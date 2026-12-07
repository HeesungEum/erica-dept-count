// ─────────────────────────────────────────────────────────────
// AiBL 관리 포털 설정
// Firebase 웹 앱 설정값: Firebase 콘솔 > 프로젝트 설정 > 내 앱 > SDK 설정 및 구성
// 이 값들은 비밀키가 아니며 공개되어도 됩니다. 접근 통제는 보안 규칙(firestore.rules, storage.rules)이 담당합니다.
// ─────────────────────────────────────────────────────────────
export const FIREBASE_CONFIG = {
  apiKey: "YOUR_API_KEY",
  authDomain: "YOUR_PROJECT_ID.firebaseapp.com",
  projectId: "YOUR_PROJECT_ID",
  storageBucket: "YOUR_PROJECT_ID.firebasestorage.app",
  messagingSenderId: "YOUR_SENDER_ID",
  appId: "YOUR_APP_ID"
};

// 로그인 허용 도메인 (한양 구글 계정)
export const ALLOWED_DOMAIN = "hanyang.ac.kr";

// 사업 기본값 — 학기가 바뀌면 이 부분만 고치면 됩니다.
export const PROGRAM = {
  name: "연구실심화실습 AiBL 파일럿 수업",
  currentTerm: "2026-2",
  budgetLabel: "AI 학습지원비",
  budgetLimit: 1000000,           // 지원금(원). 집행 합계가 이보다 적으면 주의 안내
  reportDeadline: "2026-12-31",   // 최종 결과보고서 제출 기한
  maxFileMB: 30,
  contact: "교육전략기획팀 (내선 4614)"
};
