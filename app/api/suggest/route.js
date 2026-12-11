import { createClient } from "@supabase/supabase-js";
import { SECTOR_FINANCIALS, getCityBrief } from "../data.js";
import { RULES, buildPlan, resolveSources, num, niceRound } from "./engine.js";
import { searchOne, searchStatus, makePool, poolText, makeLLM } from "./research.js";
import { extractPriceLines, classifySource, factClassOf, FACT_CLASS, checkLinks, LINK_LABEL, matchBalady, GOV_SOURCES, BALADY_META } from "./sources.js";
import { researchItemPrices } from "./prices.js";
import { ORIGINS, READINESS, REVENUE_LABEL, discoveryQueries, normalizeCandidate, admitCandidate, diversifyCandidates, finalReadiness, splitScores, rankScore, pickFinal, whyRecommended, auditReport, isGeneric } from "./discovery.js";

export const runtime = "nodejs";
export const maxDuration = 60;

// ═══════════════════════════════════════════════════════════════════════
//  محرك اكتشاف الفرص — المراحل (كل مرحلة منفصلة وواضحة):
//   1) Capital Input        استقبال رأس المال والمدخلات + التحقق من الحصة
//   2) Opportunity Discovery بحث حي عن نماذج أعمال قائمة فعلاً في السعودية
//   3) Market Research      مصادر الوجود والطلب والمنافسين
//   4) Cost Research        بحث حي عن أسعار المعدات والإيجارات والتراخيص
//   5) Feasibility Engine   نموذج مالي بمعادلات في engine.js (لا من الموديل)
//   6) Capital Matching     تحجيم المشروع ليستوعب 90–100% من رأس المال
//   7) Validation Engine    فحوصات واقعية + تصنيف كل سعر من نص مصدره
//   8) Opportunity Ranking  درجة من 100 + تنويع
//   9) Results Presentation / 10) Opportunity Details  تُبنى هنا ويعرضها page.jsx
// ═══════════════════════════════════════════════════════════════════════

const LIMITS = {
  free:    { runs: 1, results: 3, candidates: 4, analyzable: false },
  premium: { runs: 7, results: 7, candidates: 9, analyzable: true }
};
const MIN_CAPITAL = 10000;

const nf = (n) => Math.round(Number(n) || 0).toLocaleString("en-US");
const cleanStr = (v, max = 400) => String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, max);
const arr = (v) => (Array.isArray(v) ? v : []);

const MODEL_TYPES = {
  production: "إنتاج وتصنيع خفيف", service: "خدمة متخصصة", commerce: "تجارة وتوزيع", equipment: "نشاط يعتمد على معدات",
  digital: "مشروع رقمي", rental: "تأجير معدات وأصول", franchise: "امتياز تجاري", acquisition: "استحواذ على مشروع قائم",
  b2b: "توريد وتعاقدات بين الشركات", agri: "زراعة وإنتاج زراعي", recycling: "إعادة تدوير", hospitality: "سياحة وضيافة",
  food: "أغذية ومشروبات", maintenance: "صيانة وإصلاح", logistics: "خدمات لوجستية", home: "خدمات منزلية"
};

function bandOf(K) {
  if (K < 40000) return { key: "micro", text: "رأس مال صغير جداً: مشاريع خفيفة بمعدات محدودة أو مشاريع خدمية/رقمية/متنقلة، ولا مجال لإيجار محل كبير" };
  if (K < 120000) return { key: "small", text: "رأس مال صغير: ورشة أو نشاط بمعدات متخصصة أو كشك أو مشروع منزلي مرخّص أو خدمة متنقلة" };
  if (K < 350000) return { key: "medium", text: "رأس مال متوسط: مشروع بموقع مستأجر ومعدات وفريق صغير، أو خط إنتاج خفيف، أو تأجير معدات" };
  if (K < 800000) return { key: "large", text: "رأس مال كبير: مصنع صغير، مركز خدمة متكامل، أسطول، امتياز تجاري معروف، أو استحواذ على نشاط قائم" };
  return { key: "xl", text: "رأس مال كبير جداً: خط إنتاج، أسطول معدات، امتياز كبير، استحواذ، أو مشروع متعدد الفروع" };
}
const ANGLES = [
  "تصنيع وإنتاج خفيف بآلة واحدة", "خدمات B2B للشركات والمنشآت", "تأجير معدات أو أصول", "صيانة وإصلاح متخصص",
  "إعادة تدوير أو تحويل مخلفات", "خدمات لوجستية وتوصيل متخصص", "تجارة بالجملة وتوزيع", "خدمات منزلية متخصصة",
  "زراعة داخلية أو إنتاج زراعي صغير", "مشروع رقمي بتكلفة تشغيل منخفضة", "امتياز تجاري متاح في السعودية", "خدمة متنقلة بمركبة مجهزة",
  "مطبخ سحابي أو إنتاج أغذية للتوريد", "نشاط سياحي وترفيهي صغير", "استحواذ على مشروع صغير قائم"
];
function pickAngles(n, seed) {
  const a = [...ANGLES]; let s = seed;
  for (let i = a.length - 1; i > 0; i--) { s = (s * 9301 + 49297) % 233280; const j = Math.floor((s / 233280) * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a.slice(0, n);
}

// ───────────────────────── الحصة والمستخدم (Supabase) ─────────────────────────
function adminDb() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}
async function userFromReq(db, req) {
  const h = req.headers.get("authorization") || "";
  const token = h.replace(/^Bearer\s+/i, "").trim();
  if (!token) return null;
  const { data, error } = await db.auth.getUser(token);
  if (error || !data?.user) return null;
  return data.user;
}
async function loadProfile(db, uid) {
  const { data, error } = await db.from("profiles").select("is_premium, suggest_free_used, suggest_premium_used").eq("id", uid).maybeSingle();
  if (error) {
    if (/suggest_/.test(error.message || "") || error.code === "42703") throw new Error("SQL_NOT_RUN");
    throw new Error("PROFILE_ERROR: " + error.message);
  }
  return data || { is_premium: false, suggest_free_used: 0, suggest_premium_used: 0 };
}
function quotaOf(p) {
  const tier = p.is_premium ? "premium" : "free";
  const L = LIMITS[tier];
  const used = tier === "premium" ? (p.suggest_premium_used || 0) : (p.suggest_free_used || 0);
  return { tier, limit: L.runs, used, remaining: Math.max(0, L.runs - used), max_results: L.results, analyzable: L.analyzable };
}
// حجز المحاولة قبل التنفيذ (تحديث مشروط) حتى لا تُستهلك الحصة بطلبات متوازية
async function reserveRun(db, uid, tier, used) {
  const col = tier === "premium" ? "suggest_premium_used" : "suggest_free_used";
  const { data, error } = await db.from("profiles").update({ [col]: used + 1 }).eq("id", uid).eq(col, used).select("id");
  return !error && Array.isArray(data) && data.length === 1;
}
async function refundRun(db, uid, tier) {
  const col = tier === "premium" ? "suggest_premium_used" : "suggest_free_used";
  try {
    const { data } = await db.from("profiles").select(col).eq("id", uid).maybeSingle();
    const cur = (data && data[col]) || 0;
    if (cur > 0) await db.from("profiles").update({ [col]: cur - 1 }).eq("id", uid);
  } catch (e) { console.error("refund failed", e.message); }
}

// ───────────────────────── البرومبتات ─────────────────────────
const SYS = `أنت محلل فرص استثمارية في السوق السعودي. وظيفتك استخراج الحقائق من نتائج البحث المرفقة وتنظيمها، لا التأليف. قواعد غير قابلة للتجاوز: لا تخترع مشروعاً أو سعراً أو مورداً أو رابطاً أو إحصاءة. أي معلومة لا يدعمها مصدر مرقّم من النتائج المرفقة اتركها فارغة أو علّمها «يحتاج عرض سعر». لا تضمن أرباحاً. ترجع JSON صحيحاً فقط بدون أي نص خارجه.`;

function discoveryPrompt({ K, city, sector, operator, premises, targetNum, avoid, band, pool, maxCand }) {
  const opHint = operator === "self" ? "سيديره صاحبه بنفسه (فريق صغير جداً)." : operator === "staff" ? "سيعتمد على موظفين ومدير." : "";
  const premHint = premises === "own" ? "يملك موقعاً جاهزاً." : premises === "rent" ? "سيستأجر موقعاً." : premises === "online" ? "بدون موقع مادي (أونلاين أو متنقل)." : "";
  return `رأس المال المتاح: ${nf(K)} ريال سعودي.
${band.text}
${city ? `المدينة: ${city}` : "المدينة: غير محددة (حدّد المدن الأنسب لكل فرصة)"}
${sector ? `القطاع المفضّل: ${sector} — نوّع داخله: نماذج أعمال مختلفة (تصنيع/خدمة/B2B/تأجير/اشتراك…) وعملاء مختلفين، ولا تكرر الفكرة نفسها.` : ""}
${opHint} ${premHint}
${targetNum > 0 ? `الربح الشهري المطلوب: ${nf(targetNum)} ريال (لا تَعِد به إن لم تدعمه الأرقام).` : ""}
${avoid.length ? `ظهرت له سابقاً (لا تكررها ولا ما يشبهها): ${avoid.slice(0, 12).join("، ")}` : ""}

نتائج البحث الحي (مرقّمة) — فيها ثلاثة أنواع: تجارب وشركات عالمية، حاجات غير مغطاة في السعودية، ونماذج محلية قائمة:
${poolText(pool.items, 420)}

المطلوب: اكتشف حتى ${maxCand} فرصة متنوعة فعلاً، لا مجرد «مشاريع لرأس مال ${nf(K)}». ابحث في ثلاث اتجاهات واجمعها:
(أ) نماذج أعمال متخصصة وأقل شهرة في أي قطاع.
(ب) تجارب عالمية (شركات/نماذج ناجحة) لم تنتشر في السعودية وتصلح للتكييف.
(ج) فجوات في السوق السعودي: حاجة غير مُلبّاة، استيراد يمكن توطينه، خدمة B2B ناقصة، عملية تقليدية يمكن تحديثها.

قواعد صارمة:
- ممنوع الأفكار العامة المكررة (مقهى، مطعم، مغسلة، متجر إلكتروني، خدمات منزلية عامة) إلا بتخصص دقيق ومبرر مكتوب في traditional_justification.
- كل فرصة لها عميل يدفع محدد وآلية إيراد واضحة (revenue_model) ومشكلة (problem) وتفسير صريح للابتكار (innovation): أين الجديد وما القيمة ولماذا يدفع العميل.
- أي شركة/نموذج عالمي تذكره في reference.company يجب أن يرد اسمه في نص مصدر مرقّم تضعه في reference.src (وإلا سيُحذف الاسم). لا تذكر أرقام نجاح أو إيرادات لشركة دون مصدر.
- الفجوة لا تثبت بغياب نتائج البحث: ضع في evidence_src مصدراً يُظهر الحاجة أو وجود النموذج في الخارج. إن لم يوجد مصدر فاجعل readiness_claim = experimental.
- existence_src: مصدر يثبت أن النموذج موجود فعلاً في السعودية (إن وُجد).
- readiness_claim: proven (قائم ويعمل في السعودية)، promising (دليل خارجي أو حاجة موثقة)، experimental (فكرة جديدة/فرضية). لا تخلط بينها.
- competition.status: direct (منافس مسمّى في مصدر)، indirect، none_found (لم يظهر في البحث؛ لا يعني غياب المنافسة)، unknown. examples: أسماء وردت في المصادر فقط.
- license.difficulty: simple|medium|high|specialist|unclear، مع activity والجهة، وفرّق بين verified_reqs (ورد في مصدر) وunverified_reqs (يحتاج تحققاً). لا تجزم بإمكانية الترخيص دون دليل.
- الحجم يناسب رأس المال كعامل اكتشاف: ما يصلح لـ ${nf(K)} فعلاً (قد يستخدم جزءاً منه ويتوسع تدريجياً، أو بلا موقع). لا تضخّم المشروع لاستهلاك كل المبلغ.
- تنوّع حقيقي في القطاع والعميل وطريقة الإيراد (revenue_kind) ولا تكرر النموذج بأسماء مختلفة. مشروع شرعي ونظامي.
- cost_queries: استعلامان بحث: أسعار أهم المعدات/المواد/الإيجار بالريال، ثم التراخيص والجهات.

أرجع JSON بهذا الشكل فقط:
{"candidates":[{"name":"","origin":"global|saudi_gap|local_innovation|proven_local","model_type":"production|service|commerce|equipment|digital|rental|franchise|acquisition|b2b|agri|recycling|hospitality|food|maintenance|logistics|home","sector":"","summary":"جملتان","problem":"","customer":"من يدفع","revenue_model":"","revenue_kind":"sale|subscription|rental|service_fee|contract|commission|usage","innovation":"","reference":{"company":"","country":"","model_note":"","src":[1]},"saudi_adaptation":"","readiness_claim":"proven|promising|experimental","evidence_src":[1],"existence_src":[1],"competition":{"status":"direct|indirect|none_found|unknown","examples":[""],"src":[1],"note":""},"license":{"activity":"","authority":"","difficulty":"simple|medium|high|specialist|unclear","verified_reqs":[""],"unverified_reqs":[""]},"traditional_justification":"","premises_need":"none|small|full","how_it_works":"","cities":["..."],"why_worth":"","main_challenge":"","demand_strength":1,"competition_intensity":1,"operator_fit":"self|staff|both","cost_queries":["",""]}]}`;
}

function modelPrompt({ K, cand, city, snippets, targetNum, priceLines = "" }) {
  return `رأس المال المتاح: ${nf(K)} ريال سعودي${city ? `، المدينة: ${city}` : ""}.
الفرصة: ${cand.name}
${cand.summary}
كيف تعمل: ${cand.how_it_works || ""}
العملاء: ${cand.buyers || ""}
${cand.problem ? `المشكلة: ${cand.problem}\n` : ""}${cand.revenue_model ? `آلية الإيراد: ${cand.revenue_model}\n` : ""}${cand.saudi_adaptation ? `التكييف للسعودية: ${cand.saudi_adaptation}\n` : ""}${targetNum > 0 ? `الربح الشهري المطلوب: ${nf(targetNum)} ريال.` : ""}

مصادر البحث المتاحة لك فقط (مرقّمة):
${snippets}
${priceLines ? `\nسطور أسعار استُخرجت آلياً من المصادر أعلاه (للاستدلال؛ استخدم الرقم فقط إن كان السطر يخص البند نفسه):\n${priceLines}\n` : ""}
ابنِ المدخلات المالية لهذا المشروع كما سيُنفّذ فعلاً. قواعد صارمة:
1. التأسيس: setup بنود حقيقية (معدات، تجهيز، إيجار وتأمين، تراخيص، مخزون أولي، تسويق إطلاق، مركبات…) بالكمية وسعر الوحدة بالريال. صمّم الإعداد الأساسي بحجم يناسب هذا المشروع فعلاً وفي حدود ${nf(K)} ريال شاملاً ${RULES.RUNWAY_MONTHS} أشهر من المصاريف الثابتة؛ لا تضخّمه لاستهلاك كل المبلغ، ويجوز أن يبدأ صغيراً ويتوسع تدريجياً. ضع scalable=true لما يزيد بزيادة الحجم (عدد الآلات، المخزون…).
2. حدّد vat لكل بند: excl إن كان السعر في المصدر «قبل الضريبة»، incl إن كان شاملها. سعر بيع unit.price اكتبه كصافي إيراد بعد خصم ضريبة القيمة المضافة. السعر الذي تجده في مصدر: اكتبه كما هو وضع رقم المصدر في src. السعر الذي لا تجده في أي مصدر: src فارغة، وأعطِ تقديراً متحفظاً (سيُعلَّم تلقائياً «يحتاج عرض سعر»). ممنوع نسب سعر لمصدر لا يذكره.
3. المصاريف الشهرية الثابتة monthly: إيجار، رواتب، كهرباء ومياه، تسويق، صيانة، اشتراكات، أخرى. لا تضع المواد الخام هنا (تدخل في تكلفة الوحدة).
4. الإيرادات: وحدة بيع واحدة (unit): السعر، تكلفتها المتغيرة (مواد خام وتغليف وعمولات وتوصيل)، وعدد الوحدات الشهرية في ثلاثة سيناريوهات (low متحفظ، base أساسي، high متفائل) مع demand_basis يوضح أساس الطلب. لا تتفاءل لجعل المشروع جذاباً.
5. التراخيص permits والموردون suppliers والمنافسون competitors: فقط ما ورد اسمه في المصادر أعلاه، مع رقم المصدر. إن لم يرد شيء اترك المصفوفة فارغة.
6. بقية الأقسام اكتبها بإيجاز وواقعية.

أرجع JSON فقط:
{"setup":[{"cat":"equipment|fitout|rent_deposit|licenses|inventory|marketing|staff_setup|vehicles|digital|other","name":"","qty":1,"unit_price":0,"scalable":false,"vat":"incl|excl|unknown","src":[],"note":""}],
"monthly":[{"cat":"rent|salaries|utilities|marketing|maintenance|subscriptions|other","name":"","amount":0,"scalable":false,"src":[],"note":""}],
"unit":{"product":"","unit_name":"","price":0,"var_cost":0,"units":{"low":0,"base":0,"high":0},"elasticity":0.7,"demand_basis":"","price_src":[]},
"staff":0,"min_scale":0.6,
"operation":{"daily":["..."],"equipment":["..."],"processes":["..."]},
"steps":["خطوة عملية مرتبة من البداية حتى الافتتاح"],
"timeline":[{"phase":"","weeks":2,"tasks":["..."]}],
"permits":[{"name":"","authority":"","note":"","src":[]}],
"suppliers":[{"name":"","what":"","src":[]}],
"competitors":[{"name":"","src":[]}],
"market":{"demand":"","targets":"","location_advice":"","size_note":"","size_src":[]},
"risks":[{"risk":"","mitigation":""}]}`;
}

// ───────────────────────── المسار الرئيسي ─────────────────────────
export async function POST(req) {
  const t0 = Date.now();
  const DEADLINE_MS = 54000;
  const remaining = () => DEADLINE_MS - (Date.now() - t0);
  let reserved = null;   // { db, uid, tier }
  let finished = false;
  try {
    const body = await req.json().catch(() => ({}));

    // ═══ 1) Capital Input + الحصة ═══
    const db = adminDb();
    if (!db) return Response.json({ error: "إعدادات الخادم ناقصة: أضف SUPABASE_SERVICE_ROLE_KEY في إعدادات Vercel" }, { status: 500 });
    const user = await userFromReq(db, req);
    if (!user) return Response.json({ error: "سجّل الدخول أولاً لاستخدام الاقتراحات", code: "AUTH" }, { status: 401 });

    let profile;
    try { profile = await loadProfile(db, user.id); }
    catch (e) {
      if (e.message === "SQL_NOT_RUN") return Response.json({ error: "لم يُجهَّز عدّاد الاقتراحات في قاعدة البيانات بعد: شغّل ملف suggestions_limits.sql في Supabase", code: "SQL" }, { status: 500 });
      return Response.json({ error: "تعذّر قراءة حسابك، حاول مرة أخرى" }, { status: 500 });
    }
    const quota = quotaOf(profile);

    if (body.action === "quota") return Response.json({ quota });

    if (quota.remaining <= 0) {
      return Response.json({
        error: quota.tier === "free" ? "استخدمت طلب الاقتراحات المجاني. اشترك لتحصل على 7 طلبات وفتح التحليل." : "استخدمت كل طلبات الاقتراحات في اشتراكك (7 من 7). تتجدد مع اشتراكك القادم.",
        code: "QUOTA", quota
      }, { status: 403 });
    }

    const K = parseInt(String(body.budget || "").replace(/\D/g, ""), 10);
    if (!K || K < MIN_CAPITAL) return Response.json({ error: `أدخل رأس مال لا يقل عن ${nf(MIN_CAPITAL)} ريال` }, { status: 400 });
    const city = body.city ? cleanStr(body.city, 40) : null;
    const filterSector = body.sector ? cleanStr(body.sector, 40) : null;
    const operator = ["self", "staff"].includes(body.operator) ? body.operator : null;
    const premises = ["own", "rent", "online"].includes(body.premises) ? body.premises : null;
    const targetNum = body.target_profit ? parseInt(String(body.target_profit).replace(/\D/g, ""), 10) || 0 : 0;
    // المجاني يحصل على الميزانية والقطاع فقط (باقي المدخلات للمشترك)
    const L = LIMITS[quota.tier];
    const useExtras = quota.tier === "premium";

    const ss = searchStatus();
    if (!ss.tavily && !ss.linkup) {
      return Response.json({ error: "خدمة البحث الحي غير مفعّلة على الخادم (أضف TAVILY_API_KEY أو LINKUP_API_KEY). لم تُستهلك محاولتك.", code: "NO_SEARCH", quota }, { status: 503 });
    }
    if (!process.env.CEREBRAS_API_KEY && !process.env.GROQ_API_KEY && !process.env.GEMINI_API_KEY && !process.env.OPENROUTER_API_KEY && !process.env.ZAI_API_KEY) {
      return Response.json({ error: "إعدادات الذكاء الاصطناعي غير مكتملة على الخادم", quota }, { status: 500 });
    }

    // حجز المحاولة (تُسترد تلقائياً لو لم تنتج نتائج)
    const ok = await reserveRun(db, user.id, quota.tier, quota.used);
    if (!ok) return Response.json({ error: "طلب آخر قيد التنفيذ لحسابك، انتظر قليلاً ثم أعد المحاولة", code: "BUSY", quota }, { status: 409 });
    reserved = { db, uid: user.id, tier: quota.tier };

    const errors = [];
    const callJSON = makeLLM({ remaining, errors });
    const band = bandOf(K);
    const pool = makePool();

    // ما ظهر له سابقاً: لا نكرر (حفظ تاريخ البحث)
    let avoid = arr(body.avoid).map(x => cleanStr(x, 80)).filter(Boolean).slice(0, 12);
    try {
      const { data: prev } = await db.from("suggestion_runs").select("names").eq("user_id", user.id).order("created_at", { ascending: false }).limit(3);
      (prev || []).forEach(r => arr(r.names).forEach(n => avoid.push(cleanStr(n, 80))));
    } catch (e) {}
    avoid = [...new Set(avoid)].slice(0, 16);

    // ═══ 2) Opportunity Discovery + 3) Market Research ═══
    const dq = discoveryQueries({ K, sector: filterSector, city: useExtras ? city : null, premium: quota.tier === "premium", seed: (Date.now() / 60000) | 0 });
    const dres = await Promise.all(dq.map(d => searchOne(d.q, { engine: d.engine, ms: 9000 })));
    dres.forEach((r, i) => pool.add(r.results, dq[i].q));
    const searchesDone = dres.filter(r => !r.failed).length;
    if (pool.items.length < 3) {
      await refundRun(db, user.id, quota.tier); reserved = null;
      return Response.json({ error: "تعذّر الوصول إلى نتائج بحث كافية الآن. لم تُستهلك محاولتك، أعد المحاولة بعد قليل.", code: "SEARCH_EMPTY", quota }, { status: 502 });
    }

    const discoveryPool = { items: pool.items.slice(0, 30) };
    let cands = [];
    try {
      const out = await callJSON(SYS, discoveryPrompt({ K, city: useExtras ? city : null, sector: filterSector, operator: useExtras ? operator : null, premises: useExtras ? premises : null, targetNum: useExtras ? targetNum : 0, avoid, band, pool: discoveryPool, maxCand: L.candidates + 3 }), { maxTokens: 7500, temperature: 0.6, validate: (p) => Array.isArray(p.candidates) && p.candidates.length > 0, capMs: 24000 });
      cands = arr(out.candidates);
    } catch (e) {
      console.error("discovery failed", e.message);
      await refundRun(db, user.id, quota.tier); reserved = null;
      return Response.json({ error: "تعذّر تحليل نتائج البحث الآن. لم تُستهلك محاولتك، أعد المحاولة.", code: "AI_FAIL", quota }, { status: 502 });
    }

    // التحقق من المرشحين: مصادر، شركة مرجعية، منافسون، تقليدي/مبتكر، ثم تنويع
    const rejected = [];
    const avoidKeys = new Set(avoid.map(a => a.toLowerCase()));
    const admitted = [];
    for (const c of cands) {
      const name = cleanStr(c.name, 120);
      if (!name) continue;
      if (avoidKeys.has(name.toLowerCase())) { rejected.push({ name, reason: "ظهرت لك سابقاً" }); continue; }
      const mt = MODEL_TYPES[c.model_type] ? c.model_type : "service";
      const cc = { ...c, name, model_type: mt };
      const n = normalizeCandidate(cc, (ids) => resolveSources(ids, pool.items), pool.items);
      const adm = admitCandidate(n, cc);
      if (!adm.ok) { rejected.push({ name, reason: adm.reason }); continue; }
      admitted.push({ c: cc, n, level: adm.level });
    }
    const dv = diversifyCandidates(admitted, L.candidates, { relax: !!filterSector });
    dv.rejected.forEach(x => rejected.push(x));
    const shortlist = dv.picked.map(it => ({ ...it.c, existence: it.n.existence, norm: it.n, evidence_level: it.level }));
    const originMix = {}; shortlist.forEach(c => { originMix[c.norm.origin] = (originMix[c.norm.origin] || 0) + 1; });
    if (!shortlist.length) {
      await refundRun(db, user.id, quota.tier); reserved = null;
      return Response.json({ error: "لم نجد فرصاً تجتاز التحقق من المصادر والتنوع لهذا المبلغ في هذه المحاولة. لم تُستهلك محاولتك، جرّب تعديل الميزانية أو القطاع.", code: "NO_VERIFIED", rejected, quota }, { status: 200 });
    }

    // ═══ 4) Cost Research ═══
    let costSearches = 0;
    const costResearch = async (list) => {
      if (remaining() <= 20000) return;
      const jobs = [];
      list.forEach((c) => {
        arr(c.cost_queries).slice(0, 2).forEach(q => { const t = cleanStr(q, 160); if (t) jobs.push({ c, q: t }); });
        if (!arr(c.cost_queries).length) jobs.push({ c, q: `سعر معدات ${c.name} السعودية ريال` });
      });
      const capJobs = jobs.slice(0, quota.tier === "premium" ? 14 : 8);
      const res = await Promise.all(capJobs.map(j => searchOne(j.q, { engine: "any", ms: 9000 })));
      res.forEach((r, i) => {
        const ids = pool.add(r.results, capJobs[i].q);
        capJobs[i].c.cost_ids = [...(capJobs[i].c.cost_ids || []), ...ids];
        if (!r.failed) costSearches++;
      });
    };
    await costResearch(shortlist);

    // ═══ 5-7) Feasibility + Capital Matching + Validation (لكل فرصة بالتوازي) ═══
    const results = [];
    let modelFails = 0;
    const study = async (c, idx) => {
      try {
        if (remaining() < 12000) { rejected.push({ name: c.name, reason: "لم يتسع الوقت لدراستها" }); return; }
        const ids = [...new Set([...(c.existence || []).map(s => s.i), ...c.norm.evidence_all.map(s => s.i), ...(c.cost_ids || [])])].slice(0, 14);
        const subset = ids.map(i => pool.items.find(p => p.i === i)).filter(Boolean);
        const snippets = poolText(subset, 520);
        const priceLines = extractPriceLines(subset, { maxLines: 14 }).map(l => `[${l.i}] ${l.line}`).join("\n");
        const m = await callJSON(SYS, modelPrompt({ K, cand: c, city: useExtras ? city : null, snippets, priceLines, targetNum: useExtras ? targetNum : 0 }), { maxTokens: 4800, temperature: 0.35, validate: (p) => Array.isArray(p.setup) && p.unit, offset: idx + 1, capMs: 26000 });

        const sectorKey = Object.keys(SECTOR_FINANCIALS).find(k => cleanStr(c.sector, 60).includes(k) || k.includes(cleanStr(c.sector, 60)));
        let marginCap = 0.45;
        if (sectorKey) { const nums = (String(SECTOR_FINANCIALS[sectorKey].profit_margin || "").match(/\d+/g) || []).map(Number); if (nums.length) marginCap = Math.min(0.6, Math.max(...nums) / 100 * 1.5); }

        const permits = arr(m.permits).map(p => ({ name: cleanStr(p.name, 120), authority: cleanStr(p.authority, 80), note: cleanStr(p.note, 200), sources: resolveSources(p.src, pool.items) })).filter(p => p.name);
        const suppliers = arr(m.suppliers).map(s => ({ name: cleanStr(s.name, 100), what: cleanStr(s.what, 140), sources: resolveSources(s.src, pool.items) })).filter(s => s.name && s.sources.length);
        const competitors = arr(m.competitors).map(s => ({ name: cleanStr(s.name, 100), sources: resolveSources(s.src, pool.items) })).filter(s => s.name && s.sources.length);
        const steps = arr(m.steps).map(s => cleanStr(s, 220)).filter(Boolean).slice(0, 9);

        const built = buildPlan(m, K, pool.items, {
          evidenceCount: c.existence.length + (resolveSources(m.market && m.market.size_src, pool.items).length ? 1 : 0),
          demand: num(c.demand_strength, 3), competition: num(c.competition_intensity, 3),
          permits: permits.length, suppliers: suppliers.length, steps: steps.length,
          operatorFit: useExtras && operator ? (c.operator_fit === "both" || c.operator_fit === operator) : false,
          marginCap
        });
        if (!built.ok) { console.log("PLAN_REJECT", c.name, built.reason, "keys=", Object.keys(m || {}).join(","), "unit=", JSON.stringify(m && m.unit).slice(0, 300), "setup_n=", Array.isArray(m && m.setup) ? m.setup.length : "none"); rejected.push({ name: c.name, reason: built.reason }); return; }
        const plan = built.plan;
        if (plan.score < RULES.MIN_SCORE) { rejected.push({ name: c.name, reason: "درجة التقييم منخفضة" }); return; }

        // المصادر المستخدمة فعلاً في هذه الفرصة (للقسم الأخير في صفحة التفاصيل)
        const srcMap = new Map();
        const addSrc = (list, usedFor) => list.forEach(s => { if (!srcMap.has(s.url)) srcMap.set(s.url, { title: s.title, url: s.url, retrieved: s.retrieved, used_for: new Set() }); srcMap.get(s.url).used_for.add(usedFor); });
        addSrc(c.existence, "وجود النشاط في السعودية");
        addSrc(c.norm.evidence_all, "دليل على الفكرة أو الحاجة");
        if (c.norm.reference && c.norm.reference.verified) addSrc(c.norm.reference.sources, "تجربة مرجعية: " + c.norm.reference.company);
        addSrc(c.norm.competition.sources, "منافسة");
        plan.budget.setup_items.forEach(x => addSrc(x.sources, "سعر: " + x.name));
        plan.budget.monthly_items.forEach(x => addSrc(x.sources, "تكلفة شهرية: " + x.name));
        addSrc(plan.operation.price_sources, "سعر البيع");
        permits.forEach(p => addSrc(p.sources, "ترخيص: " + p.name));
        suppliers.forEach(s => addSrc(s.sources, "مورد: " + s.name));
        competitors.forEach(s => addSrc(s.sources, "منافس: " + s.name));
        const sources = [...srcMap.values()].map(s => ({ ...s, used_for: [...s.used_for].slice(0, 4) }));

        const bs = plan.financials.scenarios;
        const nn = c.norm; const generic = isGeneric(c);
        const rd = finalReadiness(nn, plan, c.evidence_level);
        const scores = splitScores(plan, nn, { permits: permits.length, suppliers: suppliers.length, steps: steps.length, sizeSrc: resolveSources(m.market && m.market.size_src, pool.items).length > 0 });
        const rank = rankScore(plan, nn, rd.cls, generic);
        const riskLevel = scores.risk.level;
        const cities = arr(c.cities).map(x => cleanStr(x, 30)).filter(Boolean).slice(0, 4);
        results.push({
          id: "opp_" + Math.random().toString(36).slice(2, 9),
          name: c.name, model_type: c.model_type, model_type_label: MODEL_TYPES[c.model_type], sector: cleanStr(c.sector, 60), sector_key: sectorKey || null,
          summary: cleanStr(c.summary, 320), cities: cities.length ? cities : (city && useExtras ? [city] : ["أغلب مدن المملكة"]),
          staff: plan.operation.staff,
          capital: K, capital_used: plan.budget.used, usage_pct: Math.round(plan.budget.usage * 100), remaining: plan.budget.remaining,
          fit_label: plan.budget.usage >= 0.75 ? "يستوعب المبلغ" : plan.budget.usage >= 0.45 ? "يستخدم جزءاً مع احتياطي وتوسع" : "بداية صغيرة وتوسع تدريجي",
          score: plan.score, score_breakdown: plan.score_breakdown, rank,
          origin: nn.origin, origin_label: ORIGINS[nn.origin], reference: nn.reference && nn.reference.verified ? { company: nn.reference.company, country: nn.reference.country, note: nn.reference.note } : (nn.reference ? { company: "", country: "", note: nn.reference.note, unverified: true } : null),
          problem: nn.problem, customer: nn.customer, revenue_model: nn.revenue_model, revenue_kind: nn.revenue_kind, revenue_kind_label: REVENUE_LABEL[nn.revenue_kind], innovation: nn.innovation, adaptation: nn.adaptation,
          competition: { status: nn.competition.status, label: nn.competition.label, examples: nn.competition.examples, note: nn.competition.note },
          license: nn.license, readiness: rd, scores, generic, candidate_notes: nn.notes, evidence_level: c.evidence_level,
          revenue: { low: niceRound(bs.conservative.revenue), base: niceRound(bs.base.revenue), high: niceRound(bs.optimistic.revenue) },
          profit: { low: niceRound(bs.conservative.net_operating_profit), base: niceRound(bs.base.net_operating_profit), high: niceRound(bs.optimistic.net_operating_profit) },
          payback_months: plan.financials.payback_months,
          risk_level: riskLevel,
          why: cleanStr(c.why_worth, 260), challenge: cleanStr(c.main_challenge, 260),
          verified_share: Math.round(plan.verification.sourced_share * 100),
          warnings: plan.validation.warnings,
          target_fit: targetNum > 0 && useExtras ? (bs.conservative.net_operating_profit >= targetNum ? "meets" : bs.base.net_operating_profit >= targetNum ? "possible_base" : bs.optimistic.net_operating_profit >= targetNum ? "possible" : "below") : null,
          details: {
            definition: { sells: plan.operation.product, buyers: cleanStr(c.buyers, 260), how: cleanStr(c.how_it_works, 360) },
            operation: { daily: arr(m.operation && m.operation.daily).map(x => cleanStr(x, 200)).slice(0, 6), equipment: arr(m.operation && m.operation.equipment).map(x => cleanStr(x, 100)).slice(0, 10), processes: arr(m.operation && m.operation.processes).map(x => cleanStr(x, 200)).slice(0, 6), staff: plan.operation.staff },
            steps,
            timeline: arr(m.timeline).slice(0, 6).map(t => ({ phase: cleanStr(t.phase, 80), weeks: Math.max(1, Math.round(num(t.weeks, 2))), tasks: arr(t.tasks).map(x => cleanStr(x, 140)).slice(0, 4) })).filter(t => t.phase),
            budget: plan.budget,
            financials: plan.financials,
            unit: { name: plan.operation.unit_name, price: plan.operation.price, var_cost: plan.operation.var_cost, demand_basis: plan.operation.demand_basis, price_basis: plan.operation.price_basis, price_sources: plan.operation.price_sources, price_basis_label: plan.operation.price_basis_label },
            market: { demand: cleanStr(m.market && m.market.demand, 360), targets: cleanStr(m.market && m.market.targets, 260), location_advice: cleanStr(m.market && m.market.location_advice, 260), size_note: resolveSources(m.market && m.market.size_src, pool.items).length ? cleanStr(m.market && m.market.size_note, 260) : "", competitors, competition_note: `شدة المنافسة المقدّرة ${num(c.competition_intensity, 3)} من 5` },
            suppliers, permits,
            risks: arr(m.risks).slice(0, 5).map(r => ({ risk: cleanStr(r.risk, 180), mitigation: cleanStr(r.mitigation, 220) })).filter(r => r.risk),
            sources,
            verification: plan.verification
          }
        });
      } catch (e) {
        console.error("candidate failed", c.name, e.message);
        const isModel = /ALL_PROVIDERS_FAILED|NO_AI_KEYS/.test(e.message || "");
        if (isModel) modelFails++;
        rejected.push({ name: c.name, reason: isModel ? "خدمة الذكاء الاصطناعي مشغولة أو متوقفة مؤقتاً" : "تعذّر إكمال دراستها" });
      }
    };
    await Promise.all(shortlist.map(study));
    // جولة إنقاذ: إن لم تجتز 4 فرص نكمل بدراسة مرشحين مؤهلين لم يُدرسوا (بلا خفض لأي معيار تحقق)
    const MIN_SHOW = quota.tier === "premium" ? 4 : 3;
    let rescued = 0;
    if (results.length < MIN_SHOW && remaining() > 24000 && dv.leftover.length) {
      const extra = dv.leftover.slice(0, 4).map(it => ({ ...it.c, existence: it.n.existence, norm: it.n, evidence_level: it.level }));
      await costResearch(extra);
      if (remaining() > 14000) { await Promise.all(extra.map((c, k) => study(c, shortlist.length + k))); rescued = extra.length; }
    }

    { const done = new Set(results.map(r => r.name)); for (let i = rejected.length - 1; i >= 0; i--) if (done.has(rejected[i].name)) rejected.splice(i, 1); }
    // ═══ 8) Opportunity Ranking ═══
    const top = pickFinal(results, L.results, MIN_SHOW);
    if (!top.length) {
      await refundRun(db, user.id, quota.tier); reserved = null;
      console.log("NONE_PASSED rejected=", JSON.stringify(rejected), "errors=", JSON.stringify(errors));
      if (modelFails >= Math.ceil(shortlist.length / 2)) {
        return Response.json({ error: "خدمة الذكاء الاصطناعي مشغولة الآن (تجاوز حد الاستخدام). لم تُستهلك محاولتك، أعد المحاولة بعد دقيقة.", code: "AI_BUSY", rejected, quota }, { status: 200 });
      }
      return Response.json({ error: "حللنا الفرص لكن لم تجتز أي فرصة التحقق الكامل لهذا المبلغ. لم تُستهلك محاولتك، جرّب مبلغاً أو قطاعاً مختلفاً.", code: "NONE_PASSED", summary: { capital: K, analyzed: shortlist.length, passed: 0 }, rejected, quota }, { status: 200 });
    }

    // ═══ 9) المصادر: تصنيف + أدلة أسعار مستقلة + فحص روابط + مراجع حكومية + حقيقة/توقع ═══
    try {
      if (remaining() > 14000) {
        const targets = [];
        top.slice(0, 3).forEach(o => o.details.budget.setup_items.filter(x => x.basis !== "verified" && x.cat === "equipment").sort((a, b) => b.amount - a.amount).slice(0, 2).forEach(x => targets.push({ item: x, name: x.name })));
        const ev = await researchItemPrices(targets.map(t => ({ name: t.name, kind: "equipment" })), { searchOne, city: useExtras ? (city || "") : "", maxQueries: 6, isOver: () => remaining() < 9000 });
        ev.forEach((e, i) => { const t = targets[i]; if (t && e.summary.n) t.item.price_evidence = { summary: e.summary, observations: e.observations.map(o => ({ value: o.value, url: o.url, title: o.title, excerpt: o.excerpt, reliability: o.reliability, kind: o.kind_label, retrieved: o.retrieved })), note: "أسعار وُجدت في نتائج بحث مستقل للمقارنة فقط؛ لم تُغيَّر أرقام الخطة بناءً عليها." }; });
      }
    } catch (e) { console.error("price evidence failed", e && e.message); }
    let links = {};
    try {
      const urls = []; top.forEach(o => o.details.sources.forEach(s => urls.push(s.url)));
      if (remaining() > 6000) links = await checkLinks(urls.slice(0, 30), { timeoutMs: 3000, concurrency: 8, isOver: () => remaining() < 2500 });
    } catch (e) { console.error("link check failed", e && e.message); }
    const hintOf = (u) => (u || []).some(x => /ترخيص/.test(x)) ? "E" : (u || []).some(x => /منافس/.test(x)) ? "F" : (u || []).some(x => /إيجار|ايجار|مستودع|محل/.test(x)) ? "C" : (u || []).some(x => /مخزون|مواد|خام/.test(x)) ? "D" : "B";
    top.forEach(o => {
      const d = o.details;
      d.sources = d.sources.map(s => { const c = classifySource(s.url, hintOf(s.used_for)); const lk = links[s.url]; return { ...s, kind: c.kind, kind_label: c.kind_label, reliability: c.reliability, site_type: c.site_type, link_status: lk ? lk.status : null, link_label: lk ? LINK_LABEL[lk.status] : null, link_checked_at: lk ? lk.checked_at : null }; });
      d.budget.setup_items.forEach(x => { x.fact_class = factClassOf(x.basis, x.sources, "B"); x.fact_label = FACT_CLASS[x.fact_class].label; });
      d.budget.monthly_items.forEach(x => { x.fact_class = factClassOf(x.basis, x.sources, "B"); x.fact_label = FACT_CLASS[x.fact_class].label; });
      d.unit.price_fact_class = factClassOf(d.unit.price_basis || "needs_quote", d.unit.price_sources || [], "B");
      d.unit.demand_fact_class = "assumption"; d.unit.demand_fact_label = FACT_CLASS.assumption.label;
      d.unit.price_fact_label = FACT_CLASS[d.unit.price_fact_class].label;
      d.financials.fact_class = "forecast"; d.financials.fact_label = FACT_CLASS.forecast.label;
      d.gov = { balady: matchBalady([o.name, o.sector, d.definition && d.definition.sells].filter(Boolean).join(" ")), balady_meta: BALADY_META, refs: GOV_SOURCES };
    });

    top.forEach(o => { o.why_recommended = whyRecommended(o); });
    const updatedAt = new Date().toISOString();
    const finalQuota = { ...quota, used: quota.used + 1, remaining: Math.max(0, quota.remaining - 1) };
    const notes = [];
    if (top.some(o => o.usage_pct < 60)) notes.push("بعض الفرص تبدأ بحجم أصغر من المبلغ ويمكن التوسع تدريجياً؛ لم نضف مصروفات وهمية لاستهلاك المبلغ كاملاً.");
    notes.push("الجاهزية (مثبت/واعد/تجريبي) تُخفَّض آلياً إذا لم تدعمها المصادر، والمقاييس الخمسة منفصلة ولا تُجمع في درجة موثوقية واحدة.");
    notes.push("الأرباح المعروضة تشغيلية قبل راتب المالك والزكاة والضريبة، وهي تقدير وليست ضماناً.");
    notes.push("كل سعر مصنّف: «تم التحقق» حين وُجد الرقم نفسه في المصدر، «تقدير مبني على مصدر»، أو «يحتاج عرض سعر». اطلب عروض أسعار فعلية قبل أي التزام.");

    const payload = {
      capital: K, city: city || "", updated_at: updatedAt,
      summary: { capital: K, candidates_found: cands.length, analyzed: shortlist.length, passed: results.length, shown: top.length, rejected: rejected.length, searches: searchesDone + costSearches, sources: pool.items.length, live_research: true, engines: ss, updated_at: updatedAt },
      opportunities: top, rejected: rejected.slice(0, 20), notes, fact_legend: FACT_CLASS, quota: finalQuota, limits: { analyzable: L.analyzable, tier: quota.tier }
    };

    payload.audit = auditReport({ capital: K, at: updatedAt.slice(0, 16).replace('T', ' '), searches_ok: searchesDone + costSearches, searches_total: dq.length + (costSearches || 0), pool_size: pool.items.length, candidates: cands.length, studied: shortlist.length }, top, rejected);

    // حفظ تاريخ البحث (أفضل جهد: لا يمنع النتائج لو الجدول غير موجود)
    try {
      const { data: saved } = await db.from("suggestion_runs").insert({ user_id: user.id, capital: K, city: city || null, tier: quota.tier, names: top.map(o => o.name), payload: { summary: payload.summary, queries: pool.queries.map(q => q.query), opportunities: top.map(o => ({ name: o.name, score: o.score, usage_pct: o.usage_pct, sources: o.details.sources })) } }).select("id").maybeSingle();
      if (saved && saved.id) payload.run_id = saved.id;
    } catch (e) {}

    // سجل المصادر في Supabase (أفضل جهد: لا يمنع النتائج لو الجدول غير موجود)
    try {
      if (payload.run_id) {
        const rows = [];
        top.forEach(o => {
          const push = (s, item, value, certainty, note) => rows.push({ run_id: payload.run_id, user_id: user.id, opp_name: o.name, kind: s.kind || "B", source_name: String(s.title || "").slice(0, 200), url: s.url, site_type: s.site_type || null, collected_at: s.retrieved || updatedAt.slice(0, 10), item: String(item || "").slice(0, 200), value: value != null && Number.isFinite(Number(value)) ? Number(value) : null, unit: value != null ? "ريال" : null, city: city || null, certainty, reliability: s.reliability != null ? s.reliability : null, last_verified_at: s.link_checked_at || null, link_status: s.link_status || null, verification_notes: String(note || "").slice(0, 300) });
          const meta = new Map(o.details.sources.map(s => [s.url, s]));
          o.details.budget.setup_items.forEach(x => (x.sources || []).forEach(src => { const s = meta.get(src.url); if (s) push(s, x.name, x.quoted_price != null ? x.quoted_price : x.unit_price, x.basis === "verified" ? "confirmed" : "estimated", `${x.basis_label}${x.vat_added ? "؛ أُضيفت ضريبة 15%" : ""}`); }));
          o.details.budget.monthly_items.forEach(x => (x.sources || []).forEach(src => { const s = meta.get(src.url); if (s) push(s, x.name, x.amount, x.basis === "verified" ? "confirmed" : "estimated", x.basis_label); }));
          o.details.sources.filter(s => !rows.some(r => r.run_id === payload.run_id && r.opp_name === o.name && r.url === s.url)).forEach(s => push(s, (s.used_for || []).join("، "), null, "estimated", "مصدر معلومة غير سعرية"));
        });
        if (rows.length) await db.from("source_records").insert(rows.slice(0, 300));
      }
    } catch (e) { console.error("source_records insert failed", e && e.message); }

    finished = true;
    return Response.json(payload);
  } catch (e) {
    console.error("suggest fatal:", e && e.message);
    return Response.json({ error: "حدث خطأ غير متوقع. لم تُستهلك محاولتك، أعد المحاولة." }, { status: 500 });
  } finally {
    if (reserved && !finished) await refundRun(reserved.db, reserved.uid, reserved.tier);
  }
}
