// ═══════════════════════════════════════════════════════════════════════
//  sources.js — تصنيف المصادر + درجة الموثوقية + فحص الروابط + المراجع الحكومية
//  لا يخترع بيانات: كل ما يخرج من هنا إما مصنَّف من الرابط نفسه أو نتيجة فحص شبكة فعلي
// ═══════════════════════════════════════════════════════════════════════
import BALADY from "./balady_activities.json";
import { nameTokens, matchesName, toLatinDigits } from "./engine.js";

// أنواع المصادر (لا تُخلط)
export const KIND_LABEL = {
  A: "مصدر حكومي",
  B: "أسعار موردين ومعدات",
  C: "إيجارات عقارية وتجارية",
  D: "أسعار مواد خام ومخزون",
  E: "إحصاءات وتقارير السوق",
  F: "منافسون وأنشطة تجارية",
  G: "عرض سعر مباشر"
};

// جدول موثوقية حسب نوع الموقع (يُحسب من الدومين فقط، ويُعرض للمستخدم كما هو)
const DOMAIN_RULES = [
  [/\.gov\.sa$|\.edu\.sa$|(^|\.)ejar\.sa$|(^|\.)stats\.gov\.sa$/, { reliability: 95, site: "جهة حكومية" }],
  [/(^|\.)(noon|amazon|extra|jarir|ikea|homecentre|sacoservices|alibaba)\.(com|sa)$/, { reliability: 78, site: "متجر/مورد معروف" }],
  [/(^|\.)(aqar\.fm|bayut\.sa|sa\.bayut\.com|wasalt\.sa|dealapp\.sa)$/, { reliability: 68, site: "بوابة عقارية" }],
  [/(^|\.)(opensooq\.com|haraj\.com\.sa|mstaml\.com|mourjan\.com|olx\.com\.sa|saudi-equipment\.com)$/, { reliability: 42, site: "إعلانات مبوبة (سعر المعلِن غير مؤكد)" }],
  [/(^|\.)(pricesworld\.net|albanknote\.com|pricena\.com|projectsegy\.com)$/, { reliability: 52, site: "موقع تجميع أسعار (قد يكون قديماً)" }],
  [/(^|\.)(facebook|instagram|x|twitter|tiktok|youtube)\.com$/, { reliability: 25, site: "شبكة اجتماعية" }]
];
export function hostOfUrl(u) { try { return new URL(u).hostname.replace(/^www\./, "").toLowerCase(); } catch (e) { return ""; } }

export function classifySource(url, hintKind) {
  const host = hostOfUrl(url);
  let rule = null;
  for (const [re, r] of DOMAIN_RULES) if (re.test(host)) { rule = r; break; }
  const gov = /\.gov\.sa$/.test(host) || host === "ejar.sa";
  const kind = gov ? "A" : (hintKind && KIND_LABEL[hintKind] ? hintKind : "B");
  return { kind, kind_label: KIND_LABEL[kind], reliability: rule ? rule.reliability : 30, site_type: rule ? rule.site : "موقع غير مصنّف", host };
}

// أصناف الحقيقة (لا تظهر التوقعات كأنها بيانات مؤكدة)
export const FACT_CLASS = {
  official: { label: "بيانات موثقة من مصدر رسمي" },
  listed: { label: "سعر معلن من مورد" },
  quote: { label: "عرض سعر مباشر" },          // لا يُنتج آلياً؛ يُدخله المستخدم فقط
  estimate: { label: "تقدير مبني على مصادر" },
  assumption: { label: "افتراض تشغيلي" },
  forecast: { label: "توقع مالي" }
};
export function factClassOf(basis, sources, hintKind) {
  if (basis === "needs_quote" || !sources || !sources.length) return "assumption";
  if (basis === "sourced") return "estimate";
  const gov = sources.some(s => classifySource(s.url, hintKind).kind === "A");
  return gov ? "official" : "listed";
}

// استخراج سطور الأسعار من نصوص المصادر (قواعد نصية بحتة، بلا ذكاء اصطناعي)
const CUR = "(?:ريال|ر\\.?\\s?س|SAR|SR|﷼)";
const NUM = "(\\d{1,3}(?:[,٬]\\d{3})+(?:\\.\\d+)?|\\d+(?:\\.\\d+)?)";
export function extractPriceLines(items, { maxLines = 14, maxChars = 170 } = {}) {
  const out = []; const seen = new Set();
  const reA = new RegExp(NUM + "\\s*" + CUR, "i");
  const reB = new RegExp(CUR + "\\s*" + NUM, "i");
  for (const p of items || []) {
    const segs = toLatinDigits(p.text || "").split(/\n+|(?<=[.!؟])\s+(?=\D)/);
    for (const seg of segs) {
      const m = reA.exec(seg) || reB.exec(seg);
      if (!m) continue;
      const value = Number(String(m[1]).replace(/[,٬]/g, ""));
      if (!Number.isFinite(value) || value <= 0) continue;
      const line = seg.replace(/\s+/g, " ").trim().slice(0, maxChars);
      const key = p.i + "|" + line;
      if (seen.has(key)) continue; seen.add(key);
      out.push({ i: p.i, value, line });
      if (out.length >= maxLines) return out;
    }
  }
  return out;
}

// ملاحظات أسعار لبند محدد: السطر يجب أن يذكر نصف كلمات اسم البند على الأقل
export function priceObservationsFor(itemName, items, { unit = "ريال", hintKind = "B" } = {}) {
  const toks = nameTokens(itemName);
  const obs = [];
  for (const p of items || []) {
    const lines = extractPriceLines([p], { maxLines: 60, maxChars: 260 });
    for (const l of lines) {
      if (matchesName(toLatinDigits(l.line), toks)) {
        const c = classifySource(p.url, hintKind);
        obs.push({ item: itemName, value: l.value, unit, source_i: p.i, url: p.url, title: p.title, excerpt: l.line.slice(0, 160), retrieved: p.retrieved, published: p.published || null, ...c });
      }
    }
  }
  return obs;
}
export function summarizeObservations(obs) {
  const v = obs.map(o => o.value).sort((a, b) => a - b);
  if (!v.length) return { n: 0, min: null, median: null, max: null, sources: 0 };
  const mid = v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2;
  return { n: v.length, min: v[0], median: mid, max: v[v.length - 1], sources: new Set(obs.map(o => o.url)).size };
}

// فحص صلاحية الروابط فعلياً. 403/405/429 غالباً حجب للبوتات وليس رابطاً معطوباً، فنُصنّفها «غير مؤكد» لا «معطوب».
export async function checkLinks(urls, { timeoutMs = 3500, concurrency = 6, isOver = () => false } = {}) {
  const uniq = [...new Set((urls || []).filter(u => /^https?:\/\//i.test(u)))];
  const out = {}; let idx = 0;
  async function one(u) {
    const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      let res = await fetch(u, { method: "HEAD", redirect: "follow", signal: ctrl.signal, headers: { "User-Agent": "Mozilla/5.0 (compatible; HamoorLinkCheck/1.0)" } });
      if (res.status === 405 || res.status === 501 || res.status === 403) {
        res = await fetch(u, { method: "GET", redirect: "follow", signal: ctrl.signal, headers: { "User-Agent": "Mozilla/5.0 (compatible; HamoorLinkCheck/1.0)", Range: "bytes=0-512" } });
      }
      const s = res.status;
      const status = s >= 200 && s < 400 ? "ok" : (s === 404 || s === 410 || s >= 500) ? "broken" : "blocked";
      return { status, http: s };
    } catch (e) {
      return { status: e && e.name === "AbortError" ? "timeout" : "unreachable", http: 0 };
    } finally { clearTimeout(t); }
  }
  async function worker() {
    while (idx < uniq.length) {
      const u = uniq[idx++];
      if (isOver()) { out[u] = { status: "skipped", http: 0, checked_at: null }; continue; }
      const r = await one(u); out[u] = { ...r, checked_at: new Date().toISOString() };
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, uniq.length) }, worker));
  return out;
}
export const LINK_LABEL = { ok: "الرابط يعمل", broken: "الرابط لا يعمل", blocked: "الموقع يمنع الفحص الآلي (افتحه يدوياً)", timeout: "انتهت مهلة الفحص", unreachable: "تعذّر الوصول", skipped: "لم يُفحص" };

// ─────────────── المراجع الحكومية ───────────────
// نوع الربط يُذكر بصدق: reference = مرجع يدوي، catalog = قائمة منشورة نستخدمها فعلاً، api = واجهة موثقة (لم نستخدمها بعد)
export const GOV_SOURCES = [
  { key: "balady", name: "بلدي — الأنشطة والتراخيص", url: "https://apps.balady.gov.sa/licensestandard/default", link: "catalog", note: "نستخدم قائمة الأنشطة (رمز واسم) المنشورة علناً لمطابقة النشاط. اشتراطات الترخيص والموقع والمساحة تُستعلم داخل الصفحة نفسها ولا توجد واجهة API موثقة، فراجعها يدوياً." },
  { key: "isic4", name: "وزارة التجارة — الدليل الوطني للأنشطة ISIC4", url: "https://mc.gov.sa/ar/guides/ISIC4/Pages/default.aspx", link: "reference", note: "بحث استرشادي يدوي بلا تحميل آلي." },
  { key: "mc_open", name: "وزارة التجارة — البيانات المفتوحة", url: "https://mc.gov.sa/ar/OpenData/pages/default.aspx", link: "reference", note: "مجموعات سنوية (سجلات وأسماء تجارية) على open.data.gov.sa، وتوجد وثيقة REST API للسجلات التجارية. لم تُستخدم آلياً بعد لأن الاستفادة منها لا تثبت الطلب على منتج بعينه." },
  { key: "monshaat", name: "منشآت — حاسبة التكاليف", url: "https://monshaat.gov.sa/ar/node/9340", link: "reference", note: "خدمة تفاعلية خلف تسجيل دخول وبلا API موثق. تُستخدم مرجعاً لتقدير الرسوم الحكومية؛ لم نستخرج منها بيانات آلياً." },
  { key: "gastat", name: "الهيئة العامة للإحصاء", url: "https://www.stats.gov.sa/", link: "reference", note: "لم نتمكن من قراءة الموقع آلياً (حجب الوصول الآلي)، فلا تُستخدم إحصاءاتها إلا إذا ظهرت في نتائج البحث بمصدر مفتوح." }
];

// مطابقة نشاط المشروع مع قائمة أنشطة بلدي (تشابه كلمات؛ لا تدّعي أن الموقع مؤهل للترخيص)
const AR_NORM = s => toLatinDigits(s || "").toLowerCase().replace(/[ً-ْـ]/g, "").replace(/[أإآ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه");
const STOP = new Set(["ال", "في", "من", "علي", "على", "او", "و", "مع", "بدون", "بكافه", "انواعها", "خدمات", "انشطه", "نشاط", "تشغيل"]);
const toks = s => AR_NORM(s).split(/[^\p{L}\p{N}]+/u).map(t => t.replace(/^(ال|وال|بال|لل)/, "")).filter(t => t.length >= 3 && !STOP.has(t));
let _idx = null;
function index() {
  if (_idx) return _idx;
  _idx = (BALADY.activities || []).map(a => ({ code: a.code, name: a.name, t: new Set(toks(a.name)) }));
  return _idx;
}
export function matchBalady(text, n = 3) {
  const q = toks(text); if (!q.length) return [];
  const qs = new Set(q);
  const scored = [];
  for (const a of index()) {
    if (!a.t.size) continue;
    let hit = 0; qs.forEach(t => { if (a.t.has(t)) hit++; });
    if (!hit) continue;
    const score = hit / Math.sqrt(qs.size * a.t.size);
    if (hit >= 2 || score >= 0.55) scored.push({ code: a.code, name: a.name, score: Number(score.toFixed(2)) });
  }
  return scored.sort((x, y) => y.score - x.score).slice(0, n);
}
export const BALADY_META = { url: BALADY.source, retrieved: BALADY.retrieved, count: (BALADY.activities || []).length };
