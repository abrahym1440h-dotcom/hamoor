// ═══════════════════════════════════════════════════════════════════════
//  discovery.js — منطق اكتشاف الفرص (بدون شبكة ولا موديل: دوال نقية قابلة للاختبار)
//  الموديل يقترح، والكود هو الذي يتحقق ويخفّض ويصنّف. لا يرفع الكود أي ادعاء لم يثبته مصدر.
// ═══════════════════════════════════════════════════════════════════════

export const ORIGINS = {
  global: "تجربة عالمية مُكيَّفة",
  saudi_gap: "حاجة غير مغطاة في السوق السعودي",
  local_innovation: "ابتكار في نموذج محلي",
  proven_local: "نموذج محلي قائم"
};
export const READINESS = {
  proven: { label: "مشروع مثبت", note: "نموذج يعمل فعلاً في السعودية وبمصادر تدعم وجوده وتكاليفه" },
  promising: { label: "فرصة واعدة", note: "للنموذج دليل خارجي أو حاجة موثقة لكن لم يثبت بعد بالحجم نفسه في السعودية" },
  experimental: { label: "فرصة تجريبية مبتكرة", note: "فكرة جديدة أو فرضية حاجة؛ تحتاج اختباراً صغيراً قبل الالتزام بالمبلغ" }
};
export const COMPETITION = {
  direct: "منافسة مباشرة واضحة",
  indirect: "منافسة غير مباشرة أو محدودة",
  none_found: "لم يُعثر على منافس في نتائج البحث (لا يعني غياب المنافسة)",
  unknown: "معلومات غير كافية عن المنافسة"
};
export const LICENSE_CLASSES = {
  simple: "ترخيص بسيط",
  medium: "ترخيص متوسط",
  high: "ترخيص معقّد",
  specialist: "يحتاج تحققاً من مختص",
  unclear: "غير واضح"
};
export const REVENUE_KINDS = ["sale", "subscription", "rental", "service_fee", "contract", "commission", "usage"];
export const REVENUE_LABEL = { sale: "بيع منتج", subscription: "اشتراك", rental: "تأجير", service_fee: "أجر خدمة", contract: "عقود توريد/خدمة", commission: "عمولة", usage: "دفع حسب الاستخدام" };

const cleanStr = (v, max = 400) => String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, max);
const arr = (v) => (Array.isArray(v) ? v : []);
const pick = (v, allowed, dflt) => (allowed.includes(v) ? v : dflt);

// ───────── تطبيع نص للمقارنة (عربي/إنجليزي) ─────────
export function norm(s) {
  return String(s || "").toLowerCase()
    .replace(/[ً-ْـ]/g, "").replace(/[أإآ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه")
    .replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
}
// هل يرد الاسم (كاملاً) في نص المصادر المذكورة؟ يمنع نسب شركة/منافس لم يذكرها المصدر.
export function nameInSources(name, sources) {
  const n = norm(name);
  if (!n || n.length < 3) return false;
  return arr(sources).some(s => (" " + norm((s.title || "") + " " + (s.snippet || s.text || s.content || "")) + " ").includes(" " + n + " "));
}

// ───────── المجالات المطروقة (تُحدّ ما لم يوجد مبرر) ─────────
export const GENERIC_RE = /(كافيه|كافي |مقهى|قهوه مختصه|قهوة مختصة|مطعم|مغسله|مغسلة|متجر الكتروني|متجر إلكتروني|تجارة الكترونيه|تجارة إلكترونية|صالون|بقاله|بقالة|خدمات منزليه عامه|خدمات منزلية عامة|توصيل طعام|cafe|coffee shop|restaurant|laundry|e-?store|online store|dropshipping)/i;
export function isGeneric(c) {
  return GENERIC_RE.test(norm(c.name) + " " + (c.name || "")) || GENERIC_RE.test(cleanStr(c.summary, 300));
}

// ───────── استعلامات الاكتشاف ─────────
export const GLOBAL_LENSES = [
  "profitable small business models emerging startups low capital service",
  "niche B2B services startups recurring revenue small team",
  "equipment rental or sharing economy small business model profitable",
  "recycling upcycling waste to product small business revenue",
  "mobile service business van franchise unit economics",
  "indoor farming vertical farming small business profitability",
  "subscription niche product small business success case",
  "specialized maintenance repair service startup franchise cost",
  "food manufacturing for B2B supply small factory startup cost",
  "tourism experience niche startups unit economics"
];
export const GAP_LENSES = [
  "فجوة في السوق السعودي احتياج غير مغطى للشركات والمصانع",
  "بدائل محلية للمنتجات المستوردة في السعودية فرصة تصنيع صغير",
  "نقص مزودي خدمة متخصصة في السعودية للمنشآت الصغيرة",
  "عمليات تقليدية يدوية في السعودية يمكن تحديثها بخدمة جديدة",
  "رؤية 2030 قطاعات ناشئة فرص مشاريع صغيرة متخصصة",
  "مشاكل يشتكي منها أصحاب المنشآت في السعودية خدمة غير متوفرة",
  "خدمات للمزارع والمصانع الصغيرة في السعودية غير متوفرة",
  "فرص في إعادة التدوير والاستدامة السعودية مشروع صغير"
];
export function rotate(list, n, seed) {
  const a = [...list]; let s = (seed >>> 0) || 1;
  for (let i = a.length - 1; i > 0; i--) { s = (s * 9301 + 49297) % 233280; const j = Math.floor((s / 233280) * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a.slice(0, n);
}
export function discoveryQueries({ K, sector, city, premium, seed }) {
  const sec = sector ? ` ${sector}` : "";
  const g = rotate(GLOBAL_LENSES, premium ? 2 : 1, seed);
  const s = rotate(GAP_LENSES, premium ? 2 : 1, seed + 7);
  const out = [];
  g.forEach(q => out.push({ q: q + (sector ? " " + sector : ""), engine: "any", lens: "global" }));
  s.forEach(q => out.push({ q: q + sec, engine: "any", lens: "saudi_gap" }));
  out.push({ q: `مشاريع مربحة${sec}${city ? " " + city : " السعودية"} رأس مال ${Math.round(K).toLocaleString("en-US")} ريال تكلفة التأسيس`, engine: "both", lens: "capital" });
  if (premium) out.push({ q: `مشاريع غير تقليدية${sec} السعودية فكرة جديدة تجربة ناجحة`, engine: "any", lens: "saudi_gap" });
  return out;
}

// ───────── تطبيع مرشّح قادم من الموديل مع التحقق من المصادر ─────────
// pool: عناصر البحث {i,title,url,snippet|content}; resolve(srcIds)->[{i,title,url,...}] من engine.resolveSources
export function normalizeCandidate(c, resolve, poolItems) {
  const notes = [];
  const origin = pick(c.origin, Object.keys(ORIGINS), "proven_local");
  const existence = resolve(c.existence_src);
  const evidence = resolve(c.evidence_src);
  const allEv = [...new Map([...existence, ...evidence].map(s => [s.url, s])).values()];
  const textOf = (list) => list.map(s => { const full = (poolItems || []).find(p => p.i === s.i) || s; return { title: full.title, snippet: full.snippet || full.content || full.text || "" }; });

  // الشركة المرجعية: لا تُقبل إلا إذا ورد اسمها في نص مصدر مستشهد به
  const ref = c.reference && typeof c.reference === "object" ? c.reference : {};
  let reference = null;
  const refName = cleanStr(ref.company, 80);
  if (refName) {
    const refSrc = resolve(ref.src).concat(evidence);
    if (nameInSources(refName, textOf(refSrc))) reference = { company: refName, country: cleanStr(ref.country, 40), note: cleanStr(ref.model_note, 240), verified: true, sources: refSrc.slice(0, 3) };
    else { notes.push(`حُذف اسم الشركة المرجعية «${refName}» لأن أي مصدر مرفق لا يذكرها`); reference = { company: "", country: "", note: cleanStr(ref.model_note, 240), verified: false, sources: [] }; }
  }

  // المنافسة
  const comp = c.competition && typeof c.competition === "object" ? c.competition : {};
  const compSrc = resolve(comp.src);
  const examples = arr(comp.examples).map(x => cleanStr(x, 80)).filter(Boolean).filter(n => nameInSources(n, textOf(compSrc.concat(allEv))));
  let compStatus = pick(comp.status, Object.keys(COMPETITION), "unknown");
  if (examples.length && (compStatus === "none_found" || compStatus === "unknown")) compStatus = "indirect";
  if (!examples.length && compStatus === "direct") compStatus = "indirect"; // «مباشرة» تحتاج اسماً موثقاً
  if (!allEv.length && !compSrc.length && compStatus !== "unknown") { compStatus = "unknown"; }

  // التراخيص
  const lic = c.license && typeof c.license === "object" ? c.license : {};
  const licClass = pick(lic.difficulty, Object.keys(LICENSE_CLASSES), "unclear");

  // الابتكار
  const innovation = cleanStr(c.innovation, 320);

  const revKind = pick(c.revenue_kind, REVENUE_KINDS, "sale");

  return {
    origin, origin_label: ORIGINS[origin], existence, evidence, evidence_all: allEv,
    reference, competition: { status: compStatus, label: COMPETITION[compStatus], examples, sources: compSrc.slice(0, 3), note: cleanStr(comp.note, 240) },
    license: { activity: cleanStr(lic.activity, 120), authority: cleanStr(lic.authority, 80), difficulty: licClass, difficulty_label: LICENSE_CLASSES[licClass], verified_reqs: arr(lic.verified_reqs).map(x => cleanStr(x, 160)).filter(Boolean).slice(0, 5), unverified_reqs: arr(lic.unverified_reqs).map(x => cleanStr(x, 160)).filter(Boolean).slice(0, 5) },
    problem: cleanStr(c.problem, 300), customer: cleanStr(c.customer || c.buyers, 240), revenue_model: cleanStr(c.revenue_model, 240), revenue_kind: revKind,
    innovation, adaptation: cleanStr(c.saudi_adaptation, 320), traditional_why: cleanStr(c.traditional_justification, 300),
    readiness_claim: pick(c.readiness_claim, Object.keys(READINESS), "experimental"),
    premises_need: pick(c.premises_need, ["none", "small", "full"], "small"),
    notes
  };
}

// ───────── المرشّح: قبول/رفض قبل الدراسة المالية ─────────
// يعيد {ok, reason, evidence_level}  evidence_level: strong | partial | none
export function admitCandidate(n, c) {
  const hasEv = n.evidence_all.length > 0;
  if (n.origin === "global" && !n.reference) return { ok: false, reason: "تجربة عالمية بلا ذكر لنموذج أو شركة مرجعية" };
  if (n.origin === "global" && !hasEv) return { ok: false, reason: "تجربة عالمية بلا مصدر يثبت وجودها" };
  if (!n.problem && !n.customer) return { ok: false, reason: "لا تحدد مشكلة ولا عميلاً دافعاً" };
  if (!n.revenue_model) return { ok: false, reason: "لا تحدد آلية الإيراد" };
  if (isGeneric(c) && n.traditional_why.length < 40) return { ok: false, reason: "نشاط تقليدي مكرر بلا تخصص أو مبرر مقنع" };
  return { ok: true, level: hasEv ? (n.existence.length ? "strong" : "partial") : "none" };
}

// تنويع ما قبل الدراسة: لا أكثر من مرشحين لكل (نوع نموذج)، ولا أكثر من 2 لكل طريقة إيراد، ومرشح تقليدي واحد، ومرشحان بلا دليل
export function diversifyCandidates(list, max, opt = {}) {
  const out = []; const rej = []; const leftover = [];
  const TYPE_CAP = opt.relax ? 4 : 2, REV_CAP = opt.relax ? 5 : 3;
  const type = {}, rev = {}; let generic = 0, noEv = 0;
  const sorted = [...list].sort((a, b) => (b.level === "strong") - (a.level === "strong") || (b.n.origin !== "proven_local") - (a.n.origin !== "proven_local"));
  const originCount = {};
  for (const it of sorted) {
    if (out.length >= max) { leftover.push(it); continue; }
    const t = it.c.model_type;
    if ((type[t] || 0) >= TYPE_CAP) { rej.push({ name: it.c.name, reason: "نوع نموذج مكرر ضمن النتائج" }); leftover.push(it); continue; }
    if ((rev[it.n.revenue_kind] || 0) >= REV_CAP) { rej.push({ name: it.c.name, reason: "آلية إيراد مكررة" }); leftover.push(it); continue; }
    if (isGeneric(it.c)) { if (generic >= 1) { rej.push({ name: it.c.name, reason: "نشاط تقليدي (يُسمح بواحد فقط)" }); continue; } generic++; }
    if (it.level === "none") { if (noEv >= 2) { rej.push({ name: it.c.name, reason: "فرضية بلا دليل مصدري (يُسمح باثنتين فقط)" }); continue; } noEv++; }
    type[t] = (type[t] || 0) + 1; rev[it.n.revenue_kind] = (rev[it.n.revenue_kind] || 0) + 1; originCount[it.n.origin] = (originCount[it.n.origin] || 0) + 1;
    out.push(it);
  }
  return { picked: out, rejected: rej, leftover };
}

// ───────── فئة الجاهزية: الموديل يقترح والكود يخفّض فقط ─────────
const ORDER = ["experimental", "promising", "proven"];
export function finalReadiness(n, plan, level) {
  const reasons = [];
  let cls = n.readiness_claim;
  const cap = (to, why) => { if (ORDER.indexOf(cls) > ORDER.indexOf(to)) { cls = to; reasons.push(why); } };
  if (n.origin === "global") cap("promising", "النموذج مأخوذ من تجربة خارجية ولم يثبت وجوده في السعودية بمصدر");
  if (n.origin === "saudi_gap" || n.origin === "local_innovation") cap("promising", "الفكرة تقوم على حاجة أو ابتكار لم يثبت نجاحه محلياً بعد");
  if (level === "none") cap("experimental", "لا يوجد مصدر يسند الفكرة");
  if (level === "partial") cap("promising", "المصادر تسند الفكرة وليس وجود النشاط في السعودية");
  if (n.origin === "proven_local" && !n.existence.length) cap("promising", "لا مصدر يثبت وجود النموذج في السعودية");
  const sh = plan.verification.sourced_share;
  if (cls === "proven" && sh < 0.3) cap("promising", `أقل من 30% من الميزانية مدعوم بمصادر (${Math.round(sh * 100)}%)`);
  if (cls === "proven" && !plan.financials.cashflow.conservative.survives) cap("promising", "السيناريو المتحفظ يستهلك الاحتياطي");
  if (cls === "proven" && n.license.difficulty === "unclear") cap("promising", "اشتراطات الترخيص غير واضحة");
  return { cls, label: READINESS[cls].label, note: READINESS[cls].note, downgraded: cls !== n.readiness_claim, reasons };
}

// ───────── المقاييس المنفصلة (لا درجة واحدة مضللة) ─────────
const lvl = (v) => (v == null ? "غير كافٍ" : v >= 70 ? "جيد" : v >= 45 ? "متوسط" : "ضعيف");
export function splitScores(plan, n, ctx = {}) {
  const usage = plan.budget.usage;
  // 1) ملاءمة رأس المال: الخطة تتسع للمبلغ مع احتياطي؛ لا نكافئ استهلاك كل المبلغ
  const capital = usage >= 0.6 ? 90 : usage >= 0.4 ? 75 : usage >= 0.25 ? 55 : 35;
  const capNote = usage >= 0.6 ? `الخطة تستخدم ${Math.round(usage * 100)}% من المبلغ مع احتياطي` : `الخطة الأساسية تستخدم ${Math.round(usage * 100)}% فقط؛ الباقي للتوسع التدريجي أو السيولة`;
  // 2) جودة المصادر: حصة الميزانية المسندة بمصادر
  const sh = plan.verification.sourced_share;
  const sourceQ = plan.budget.setup_items.length ? Math.round(sh * 100) : null;
  // 3) قوة دليل الطلب: مصادر مستقلة تسند الحاجة/الوجود + مصدر لحجم السوق. تقدير الموديل لقوة الطلب لا يُحسب دليلاً
  const evN = n.evidence_all.length + (ctx.sizeSrc ? 1 : 0);
  const demand = evN === 0 ? null : Math.min(90, 30 + evN * 20);
  // 4) جاهزية التنفيذ
  let ex = 0, exWhy = [];
  if ((ctx.permits || 0) > 0) { ex += 25; exWhy.push("التراخيص محددة"); }
  if ((ctx.suppliers || 0) > 0) { ex += 25; exWhy.push("موردون موثقون"); }
  if ((ctx.steps || 0) >= 4) { ex += 20; exWhy.push("خطوات التأسيس واضحة"); }
  if (plan.operation.staff <= 3) { ex += 10; exWhy.push("فريق صغير"); }
  if (n.license.difficulty === "simple") { ex += 20; exWhy.push("ترخيص بسيط"); }
  else if (n.license.difficulty === "medium") { ex += 10; }
  else if (n.license.difficulty === "high") { ex -= 10; exWhy.push("ترخيص معقّد"); }
  else if (n.license.difficulty === "specialist" || n.license.difficulty === "unclear") { ex -= 5; exWhy.push("الترخيص يحتاج تحققاً"); }
  const execution = Math.max(0, Math.min(100, ex));
  // 5) المخاطر
  let risk = 0, riskWhy = [];
  if (!plan.financials.cashflow.conservative.survives) { risk += 3; riskWhy.push("السيناريو المتحفظ يستهلك الاحتياطي"); }
  const pb = plan.financials.cashflow.base.payback_months || 99;
  if (pb > 36) { risk += 1; riskWhy.push("استرداد طويل"); }
  if (n.competition.status === "direct") { risk += 1; riskWhy.push("منافسة مباشرة موثقة"); }
  if (n.competition.status === "unknown") { risk += 1; riskWhy.push("المنافسة غير معروفة"); }
  if (n.license.difficulty === "high" || n.license.difficulty === "specialist") { risk += 1; riskWhy.push("ترخيص يحتاج مختصاً"); }
  if (n.readiness_claim === "experimental" || n.origin !== "proven_local") { risk += 1; riskWhy.push("الطلب لم يُثبت محلياً بحجم"); }
  if ((plan.validation.warnings || []).length >= 2) { risk += 1; riskWhy.push("عدة تنبيهات في الخطة"); }
  const riskLevel = risk >= 5 ? "عالٍ" : risk >= 3 ? "متوسط" : "منخفض";
  return {
    capital_fit: { value: capital, level: lvl(capital), note: capNote },
    source_quality: { value: sourceQ, level: lvl(sourceQ), note: sourceQ == null ? "لا بنود كافية" : `${sourceQ}% من الميزانية مدعوم بمصدر` },
    demand_evidence: { value: demand, level: lvl(demand), note: demand == null ? "لم يجد البحث دليلاً مستقلاً على الطلب" : `${evN} مصدر يسند الفكرة أو حجم السوق` },
    execution: { value: execution, level: lvl(execution), note: exWhy.join("، ") || "معلومات التنفيذ محدودة" },
    risk: { level: riskLevel, points: risk, note: riskWhy.join("، ") || "لا عوامل خطر بارزة في المعطيات" }
  };
}

// درجة ترتيب داخلية فقط (لا تُعرض كموثوقية)
export function rankScore(plan, n, readinessCls, generic) {
  let s = plan.score;
  s += readinessCls === "proven" ? 6 : readinessCls === "promising" ? 3 : 0;
  if (n.innovation && n.innovation.length > 30 && !generic) s += 3;
  if (generic) s -= 10;
  if (n.origin === "global" || n.origin === "saudi_gap") s += 2;
  return Math.round(s * 10) / 10;
}

// ───────── اختيار 3–7 حسب الجودة مع تنويع ─────────
export const RANK_MIN = 52;
export function pickFinal(items, maxN, minN = 3) {
  const sorted = [...items].sort((a, b) => b.rank - a.rank);
  const out = []; const sig = new Set(); const types = {};
  for (const it of sorted) {
    if (out.length >= maxN) break;
    if (it.rank < RANK_MIN && out.length >= minN) continue;
    const key = it.model_type + "|" + (it.revenue_kind || "");
    if (sig.has(key) && out.length < sorted.length) { continue; }
    if ((types[it.model_type] || 0) >= 2) continue;
    sig.add(key); types[it.model_type] = (types[it.model_type] || 0) + 1; out.push(it);
  }
  // إن قلّت النتائج عن الحد الأدنى بسبب التنويع نكمل بأعلى المتبقي (دون تكرار نفس الفرصة)
  for (const it of sorted) { if (out.length >= Math.min(minN, sorted.length)) break; if (!out.includes(it)) out.push(it); }
  return out.sort((a, b) => b.rank - a.rank);
}

// ───────── لماذا رشحت لي هذه الفرصة؟ (من الحقائق المحسوبة فقط) ─────────
export function whyRecommended(r) {
  const out = { reasons: [], capital: "", advantage: "", readiness: "", risks: [] };
  const nz = (x) => Math.round(x).toLocaleString("en-US");
  out.reasons.push(r.origin === "global" && r.reference && r.reference.verified ? `نموذج عالمي (${r.reference.company}${r.reference.country ? " — " + r.reference.country : ""}) مُكيَّف للسوق السعودي` : r.origin === "saudi_gap" ? "يستهدف حاجة غير مغطاة: " + (r.problem || "") : r.origin === "local_innovation" ? "ابتكار على نموذج محلي قائم" : "نموذج محلي له وجود موثق");
  if (r.problem) out.reasons.push("المشكلة: " + r.problem);
  if (r.customer) out.reasons.push("من يدفع: " + r.customer + (r.revenue_model ? " — الإيراد: " + r.revenue_model : ""));
  out.capital = `تحتاج الخطة ${nz(r.capital_used)} ريال من أصل ${nz(r.capital)} (${r.usage_pct}%): تأسيس + رأس مال عامل + احتياطي ${nz(r.details.budget.reserve)}.` + (r.usage_pct < 60 ? " الباقي سيولة أو توسع تدريجي، ولم نُجبر الخطة على استهلاكه." : "");
  out.advantage = r.innovation || (r.origin === "proven_local" ? "ميزتها أن النموذج قائم وتكاليفه قابلة للمقارنة بمصادر." : "");
  out.readiness = `${r.readiness.label}: ${r.readiness.note}.` + (r.readiness.reasons.length ? " (" + r.readiness.reasons.join("؛ ") + ")" : "");
  out.risks = [r.challenge, ...(r.scores.risk.note ? [r.scores.risk.note] : []), ...(r.warnings || []).slice(0, 2)].filter(Boolean).slice(0, 4);
  return out;
}

// ───────── تقرير الفحص (نص مضغوط للنسخ) ─────────
export function auditReport(meta, results, rejected) {
  const L = [];
  L.push(`تقرير فحص — رأس المال ${meta.capital} ريال — ${meta.at}`);
  L.push(`مصادر البحث: ${meta.searches_ok}/${meta.searches_total} عمليات ناجحة، عناصر في المجمّع: ${meta.pool_size}، مرشحون: ${meta.candidates}، دُرس: ${meta.studied}، ظهر: ${results.length}`);
  results.forEach((r, i) => {
    L.push(`${i + 1}) ${r.name} | ${r.readiness.label} | ${r.origin_label}${r.reference && r.reference.verified ? " (" + r.reference.company + "/" + r.reference.country + ")" : ""} | ${r.model_type_label} | إيراد: ${r.revenue_kind_label}`);
    L.push(`   رأس المال المستخدم ${r.usage_pct}% | ربح أساسي/شهر ${r.profit.base} | استرداد ${r.payback_months || ">60"} شهر | مسندة بمصادر ${r.verified_share}% | منافسة: ${r.competition.label} | ترخيص: ${r.license.difficulty_label}`);
    L.push(`   مقاييس: رأس المال ${r.scores.capital_fit.level} | مصادر ${r.scores.source_quality.level} | دليل الطلب ${r.scores.demand_evidence.level} | تنفيذ ${r.scores.execution.level} | مخاطر ${r.scores.risk.level}`);
    if (r.readiness.downgraded) L.push(`   خُفّضت الجاهزية: ${r.readiness.reasons.join("؛ ")}`);
  });
  if (rejected && rejected.length) { L.push("المستبعدة:"); rejected.slice(0, 20).forEach(x => L.push(`- ${x.name}: ${x.reason}`)); }
  return L.join("\n");
}
