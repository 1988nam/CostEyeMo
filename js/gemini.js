/**
 * CostEyeMo — Gemini 클라이언트 (JSON 스키마 강제 + 재시도)
 * 가챙이 worker/src/gemini.js, 모챙이 js/gemini.js 패턴 이식.
 *
 * 역할 제한: 파싱·매칭 "제안"과 사유문 생성만. 숫자 계산은 절대 시키지 않는다.
 * 키가 없으면 조용히 실패하고 호출측이 휴리스틱으로 대체한다.
 */
(function (root) {
  'use strict';

  function cfg() {
    return (root.CosteyemoConfig && root.CosteyemoConfig.get()) || {};
  }

  /** 코드펜스·앞뒤 잡음을 견디는 JSON 파서 (모챙이 _parseJSON 계열) */
  function parseJson(text) {
    if (!text) return null;
    let t = text.trim();
    const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/);
    if (fence) t = fence[1].trim();
    try { return JSON.parse(t); } catch (e) { /* fallthrough */ }
    const start = t.search(/[{[]/);
    if (start >= 0) {
      const open = t[start], close = open === '{' ? '}' : ']';
      const end = t.lastIndexOf(close);
      if (end > start) {
        try { return JSON.parse(t.slice(start, end + 1)); } catch (e) { /* give up */ }
      }
    }
    return null;
  }

  /**
   * 스키마 강제 JSON 호출. 실패 시 1회 재시도 후 null (호출측 휴리스틱 폴백).
   * @param prompt  사용자 프롬프트 (데이터는 <DATA> 태그로 감싸 인젝션 방어)
   * @param schema  Gemini responseSchema (JSON Schema 부분집합)
   */
  async function callJSON(systemText, prompt, schema) {
    const c = cfg();
    const key = c.GEMINI_API_KEY;
    if (!key) return null;
    const model = c.GEMINI_MODEL || 'gemini-2.5-flash';
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`;
    const body = {
      systemInstruction: { parts: [{ text: systemText }] },
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: {
        responseMimeType: 'application/json',
        responseSchema: schema,
        temperature: 0.1,
      },
    };
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        if (!res.ok) {
          if (res.status === 429 || res.status >= 500) continue; // 재시도
          console.warn('Gemini 오류', res.status, await res.text());
          return null;
        }
        const data = await res.json();
        const text = data && data.candidates && data.candidates[0]
          && data.candidates[0].content && data.candidates[0].content.parts
          && data.candidates[0].content.parts.map(p => p.text || '').join('');
        const parsed = parseJson(text);
        if (parsed) return parsed;
      } catch (e) {
        console.warn('Gemini 호출 실패', e);
      }
    }
    return null;
  }

  const Gemini = { callJSON, parseJson };
  root.Gemini = Gemini;
  if (typeof module !== 'undefined' && module.exports) module.exports = Gemini;
})(typeof globalThis !== 'undefined' ? globalThis : this);
