/**
 * CostEyeMo 기본 설정 (챙이 시리즈 BYO-key 패턴)
 *
 * 개인 설정은 이 파일을 js/config.js 로 복사해 수정하거나(커밋 금지),
 * 화면 우상단 ⚙ 설정 모달에서 입력하면 localStorage에 저장된다.
 * 우선순위: localStorage > js/config.js > 이 파일
 */
window.COSTEYEMO_DEFAULTS = {
  // Gemini (선택) — 없으면 AI 제안 기능만 꺼지고 나머지는 전부 동작
  GEMINI_API_KEY: '',
  GEMINI_MODEL: 'gemini-2.5-flash',

  // Google Drive 연동 (선택) — Google Cloud OAuth 클라이언트 ID.
  // 승인된 자바스크립트 원본에 http://localhost:5173 (및 배포 도메인) 등록 필요.
  // 없으면 Drive 저장/이력 기능만 꺼지고 나머지는 전부 동작.
  GOOGLE_CLIENT_ID: '',

  // 판정 밴드 (%) — |편차|≤ok 적정, ≤warn 검토요망, 초과 과다/과소
  BAND_OK: 5,
  BAND_WARN: 15,

  // 도면 단위 기본값 ($INSUNITS 없을 때)
  DEFAULT_DRAWING_UNIT: 'mm',

  // costeyemo-worker URL (Phase 1.5 — 조달청 가격정보 프록시)
  WORKER_BASE: '',
};
