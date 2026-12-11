// ═══════════════════════════════════════════════════════════════════════
//  research.js — البحث الحي (Tavily + Linkup) واستدعاء الموديل (سلسلة مزودين)
//  لا يخترع شيئاً: إذا لم يتوفر مفتاح بحث أو فشل البحث تُرجع الدوال حالة صريحة
//  ويعرضها route.js للمستخدم بدل ادّعاء أن البحث تم.
// ═══════════════════════════════════════════════════════════════════════

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

export function extractJSON(text) {
  if (!text) return null;
  let t = String(text).trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/i, "").trim();
  try { return JSON.parse(t); } catch (e) {}
  const a = t.indexOf("{"), b = t.lastIndexOf("}");
  if (a >= 0 && b > a) { try { return JSON.parse(t.slice(a, b + 1)); } catch (e) {} }
  return null;
}

// ─────────────── البحث ───────────────
// حدّ التوازي للبحث: Linkup/Tavily يرجعان 429 لو أُرسلت كل الاستعلامات دفعة واحدة
let _active = 0; const _waiters = [];
async function limited(fn, max = 2) {
  if (_active >= max) await new Promise(r => _waiters.push(r));
  _active++;
  try { return await fn(); }
  finally { _active--; const n = _waiters.shift(); if (n) n(); }
}
async function postRetry(doFetch) {
  let res = await doFetch();
  if (res.status === 429) { await sleep(1300); res = await doFetch(); }
  return res;
}

const _cache = new Map();           // تخزين مؤقت داخل نسخة الخادم (6 ساعات) لتوفير حصة البحث
const CACHE_MS = 6 * 60 * 60 * 1000;

export function searchStatus() {
  return { tavily: !!process.env.TAVILY_API_KEY, linkup: !!process.env.LINKUP_API_KEY };
}

async function tavily(query, ms) {
  const key = process.env.TAVILY_API_KEY; if (!key) return null;
  const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await postRetry(() => fetch("https://api.tavily.com/search", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": `Bearer ${key}` },
      body: JSON.stringify({ api_key: key, query, search_depth: "basic", max_results: 6, include_answer: false }),
      signal: ctrl.signal
    }));
    if (!res.ok) { console.error("Tavily", res.status); return null; }
    const data = await res.json();
    return (data.results || []).map(r => ({ title: String(r.title || "").slice(0, 120), url: r.url || "", text: String(r.content || "").slice(0, 700), published: r.published_date || null, engine: "tavily" }));
  } catch (e) { console.error("Tavily exc", e.message); return null; }
  finally { clearTimeout(t); }
}

async function linkup(query, ms) {
  const key = process.env.LINKUP_API_KEY; if (!key) return null;
  const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await postRetry(() => fetch("https://api.linkup.so/v1/search", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": `Bearer ${key}` },
      body: JSON.stringify({ q: query, depth: "standard", outputType: "searchResults", includeImages: false }),
      signal: ctrl.signal
    }));
    if (!res.ok) { console.error("Linkup", res.status); return null; }
    const data = await res.json();
    return (data.results || []).slice(0, 6).map(r => ({ title: String(r.name || r.title || "").slice(0, 120), url: r.url || "", text: String(r.content || r.snippet || "").slice(0, 700), engine: "linkup" }));
  } catch (e) { console.error("Linkup exc", e.message); return null; }
  finally { clearTimeout(t); }
}

// engine: "both" (للاكتشاف) أو "any" (الأول المتاح — لتوفير الحصة)
export async function searchOne(query, { engine = "any", ms = 9000 } = {}) {
  const ck = engine + "|" + query;
  const hit = _cache.get(ck);
  if (hit && Date.now() - hit.at < CACHE_MS) return { results: hit.results, cached: true };
  let results = null;
  if (engine === "both") {
    const [a, b] = await Promise.all([limited(() => tavily(query, ms)), limited(() => linkup(query, ms))]);
    results = [...(a || []), ...(b || [])];
    if (!a && !b) results = null;
  } else {
    results = await limited(() => tavily(query, ms));
    if (!results || !results.length) { const l = await limited(() => linkup(query, ms)); if (l) results = l; }
  }
  if (results && results.length) _cache.set(ck, { at: Date.now(), results });
  return { results: results || [], cached: false, failed: results === null };
}

// مجمّع المصادر: كل نتيجة لها رقم ثابت i، وروابط مكررة تُدمج
export function makePool() {
  const items = []; const byUrl = new Map(); const queries = [];
  const today = new Date().toISOString().slice(0, 10);
  return {
    items, queries,
    add(results, query) {
      const ids = [];
      (results || []).forEach(r => {
        if (!r.url || !/^https?:\/\//i.test(r.url) || !r.text) return;
        let key = r.url.replace(/#.*$/, "").replace(/\/$/, "");
        if (byUrl.has(key)) { ids.push(byUrl.get(key).i); return; }
        const it = { i: items.length + 1, title: r.title || key, url: r.url, text: r.text, retrieved: today, published: r.published || null, query, engine: r.engine };
        items.push(it); byUrl.set(key, it); ids.push(it.i);
      });
      queries.push({ query, ids });
      return ids;
    }
  };
}

export function poolText(items, maxChars = 520) {
  return items.map(p => `[${p.i}] ${p.title} — ${p.url}\n${p.text.slice(0, maxChars).replace(/\s+/g, " ")}`).join("\n\n");
}

// ─────────────── الموديل ───────────────
// مزوّد رصيده منتهٍ/مفتاحه مرفوض (401/402/403) يُتجاوز 30 دقيقة، ومزوّد تجاوز الحد (429) يُترك 20 ثانية
const _cool = new Map();
function coolUntil(name) { return _cool.get(name) || 0; }
function noteFailure(name, msg) {
  const m = /_FAIL_(\d{3})$/.exec(msg || "");
  if (!m) return;
  const st = +m[1];
  if (st === 401 || st === 402 || st === 403) _cool.set(name, Date.now() + 30 * 60 * 1000);
  else if (st === 429) _cool.set(name, Date.now() + 20 * 1000);
}
export function makeLLM({ remaining, errors }) {
  async function withRetry(fn, tries = 2) {
    let last;
    for (let i = 0; i < tries; i++) {
      try { return await fn(); }
      catch (e) {
        last = e;
        const retryable = /_FAIL_(429|500|502|503|504|PARSE)$/.test(e.message || "");
        if (!retryable || i === tries - 1 || remaining() < 9000) break;
        await sleep(e.retryAfter ? Math.min(e.retryAfter * 1000 + 200, 4000) : 700 * (i + 1));
      }
    }
    throw last;
  }

  async function openai({ name, url, key, model, capMs, sys, usr, maxTokens, temperature, validate, extra = {} }) {
    const ctrl = new AbortController();
    const ms = Math.max(1500, Math.min(capMs, remaining() - 800));
    const timer = setTimeout(() => ctrl.abort(), ms);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": `Bearer ${key}` },
        body: JSON.stringify({ model, messages: [{ role: "system", content: sys }, { role: "user", content: usr }], temperature, max_tokens: maxTokens, response_format: { type: "json_object" }, ...extra }),
        signal: ctrl.signal
      });
      if (!res.ok) { const err = new Error(`${name}_FAIL_${res.status}`); err.retryAfter = Number(res.headers && res.headers.get && res.headers.get("retry-after")) || 0; throw err; }
      const data = await res.json();
      const parsed = extractJSON(data.choices?.[0]?.message?.content);
      if (!parsed || (validate && !validate(parsed))) throw new Error(`${name}_FAIL_PARSE`);
      return parsed;
    } finally { clearTimeout(timer); }
  }

  async function gemini({ model, sys, usr, maxTokens, temperature, validate }) {
    const key = process.env.GEMINI_API_KEY; if (!key) throw new Error("GEMINI_NO_KEY");
    const ctrl = new AbortController();
    const ms = Math.max(1500, Math.min(22000, remaining() - 800));
    const timer = setTimeout(() => ctrl.abort(), ms);
    try {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: sys + "\n\n" + usr }] }], generationConfig: { temperature, maxOutputTokens: maxTokens, responseMimeType: "application/json", thinkingConfig: { thinkingBudget: 0 } } }),
        signal: ctrl.signal
      });
      if (!res.ok) throw new Error("GEMINI_FAIL_" + res.status);
      const data = await res.json();
      const text = data.candidates?.[0]?.content?.parts?.map(p => p.text || "").join("") || "";
      const parsed = extractJSON(text);
      if (!parsed || (validate && !validate(parsed))) throw new Error("GEMINI_FAIL_PARSE");
      return parsed;
    } finally { clearTimeout(timer); }
  }

  // أول مزوّد يرد بنتيجة صالحة؛ offset يوزّع الاستدعاءات المتوازية على مزودين مختلفين لتخفيف حدود المعدل
  return async function callJSON(sys, usr, { maxTokens = 5000, temperature = 0.5, validate = null, offset = 0, capMs = 24000 } = {}) {
    const env = process.env;
    const all = [
      { name: "Cerebras", on: !!env.CEREBRAS_API_KEY, run: () => withRetry(() => openai({ name: "CEREBRAS", url: "https://api.cerebras.ai/v1/chat/completions", key: env.CEREBRAS_API_KEY, model: env.CEREBRAS_MODEL || "gpt-oss-120b", capMs, sys, usr, maxTokens, temperature, validate, extra: { reasoning_effort: "low" } })) },
      { name: "Groq", on: !!env.GROQ_API_KEY, run: () => withRetry(() => openai({ name: "GROQ", url: "https://api.groq.com/openai/v1/chat/completions", key: env.GROQ_API_KEY, model: env.GROQ_MODEL || "openai/gpt-oss-120b", capMs: Math.min(capMs, 20000), sys, usr, maxTokens, temperature, validate, extra: { reasoning_effort: "low" } })) },
      { name: "Gemini", on: !!env.GEMINI_API_KEY, run: async () => { let last; for (const m of ["gemini-2.5-flash", "gemini-2.5-flash-lite"]) { if (remaining() < 6000) break; try { return await withRetry(() => gemini({ model: m, sys, usr, maxTokens, temperature, validate })); } catch (e) { last = e; } } throw last || new Error("GEMINI_FAIL_NO_TIME"); } },
      { name: "OpenRouter", on: !!env.OPENROUTER_API_KEY, run: () => withRetry(() => openai({ name: "OPENROUTER", url: "https://openrouter.ai/api/v1/chat/completions", key: env.OPENROUTER_API_KEY, model: env.OPENROUTER_MODEL || "openai/gpt-oss-120b", capMs, sys, usr, maxTokens, temperature, validate })) },
      { name: "Zai", on: !!env.ZAI_API_KEY, run: () => withRetry(() => openai({ name: "ZAI", url: "https://api.z.ai/api/paas/v4/chat/completions", key: env.ZAI_API_KEY, model: env.ZAI_MODEL || "glm-4.5-flash", capMs, sys, usr, maxTokens, temperature, validate, extra: { thinking: { type: "disabled" } } })) }
    ].filter(p => p.on);
    if (!all.length) throw new Error("NO_AI_KEYS");
    let order = all.map((_, i) => all[(i + offset) % all.length]);
    const now = Date.now();
    const ready = order.filter(p => coolUntil(p.name) <= now);
    const hardDead = order.filter(p => coolUntil(p.name) - now > 60 * 1000);   // مرفوض/منتهي الرصيد
    // لو كلهم في فترة انتظار قصيرة جرّبهم كلهم، أما المنتهي رصيده فلا يُجرَّب
    order = ready.length ? ready : order.filter(p => !hardDead.includes(p));
    if (!order.length) throw new Error("ALL_PROVIDERS_FAILED: " + (errors.join(" | ") || "كل المزودين غير متاحين"));
    for (const p of order) {
      if (remaining() < 5000) { errors.push(p.name + "_SKIPPED_NO_TIME"); break; }
      try { return await p.run(); }
      catch (e) { const m = e.message || String(e); errors.push(m); noteFailure(p.name, m); console.log(p.name + " failed (" + m + ")"); }
    }
    throw new Error("ALL_PROVIDERS_FAILED: " + errors.join(" | "));
  };
}
