/**
 * costeyemo-worker — Cloudflare Worker 스켈레톤 (Phase 1.5)
 * 가챙이 worker/src/index.js 골격 계승: /health, /run(RUN_TOKEN), KV 로그 링버퍼.
 *
 * 역할 (Phase 1.5에서 구현):
 *  - /api/price?name=&spec= : data.go.kr 조달청 가격정보·표준시장단가 프록시 + KV 캐시
 *      (서비스키는 Worker secret으로 보관 — 브라우저 노출 금지)
 *  - cron: 반기 표준시장단가 갱신 → KV 적재
 *
 * 필요 시크릿: DATA_GO_KR_KEY (공공데이터포털 활용신청 후 발급), RUN_TOKEN
 */
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const cors = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    };
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors });

    if (url.pathname === '/health') {
      return Response.json({
        ok: true,
        service: 'costeyemo-worker',
        hasDataGoKrKey: !!env.DATA_GO_KR_KEY,
      }, { headers: cors });
    }

    if (url.pathname === '/api/price') {
      if (!env.DATA_GO_KR_KEY) {
        return Response.json({
          error: 'DATA_GO_KR_KEY 미설정',
          guide: '공공데이터포털(data.go.kr)에서 "나라장터 가격정보현황서비스"(15129415) 활용신청 후 wrangler secret put DATA_GO_KR_KEY 로 등록하세요.',
        }, { status: 501, headers: cors });
      }
      // TODO(Phase 1.5): 조달청 가격정보 조회 + KV 캐시
      return Response.json({ error: '미구현 (Phase 1.5)' }, { status: 501, headers: cors });
    }

    return Response.json({ error: 'not found' }, { status: 404, headers: cors });
  },

  async scheduled(event, env, ctx) {
    // TODO(Phase 1.5): 반기 표준시장단가 파일데이터 갱신 → KV
  },
};
