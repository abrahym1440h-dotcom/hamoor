// ═══════════════════════════════════════════════════════════════════════
//  engine.js — محرك الحسابات والتحقق والترتيب (بدون أي استدعاء شبكة)
//
//  الذكاء الاصطناعي هنا يقدّم «مدخلات» فقط (بنود، كميات، أسعار من مصادر، افتراضات طلب).
//  كل ما يلي يحسبه الكود بمعادلات ثابتة قابلة للاختبار:
//    - تحجيم المشروع ليستوعب 90% إلى 100% من رأس المال (والاحتياطي جزء منه)
//    - تصنيف كل سعر: تم التحقق / تقدير مبني على مصدر / يحتاج عرض سعر
//    - السيناريوهات الثلاثة ونقطة التعادل والتدفق النقدي ومدة الاسترداد
//    - التحقق من واقعية الخطة
//    - الدرجة من 100 والتنويع
// ═══════════════════════════════════════════════════════════════════════

export const RULES = {
  MIN_USE: 0.60,          // دون هذه النسبة يظهر تنبيه (لا نُجبر الخطة على استهلاك كامل المبلغ)
  MAX_USE: 1.0,
  RESERVE_PCT: 0.08,      // احتياطي الطوارئ (جزء من رأس المال نفسه)
  RUNWAY_MONTHS: 3,       // رأس مال عامل يغطي المصاريف الثابتة 3 أشهر
  MAX_SCALE_UP: 3,
  MIN_SCALE_DOWN: 0.5,
  MAX_PAYBACK_MONTHS: 60,
  MAX_BASE_MARGIN: 0.65,  // فوقه الافتراض غير معقول → يُستبعد
  MIN_SOURCED_SHARE: 0.30,// أقل حصة من الميزانية مدعومة بمصدر
  MIN_SCORE: 45,
  VAT: 0.15,              // ضريبة القيمة المضافة تُضاف على الأسعار المعلنة «قبل الضريبة»
  HORIZON_MONTHS: 60,     // أفق محاكاة التدفق النقدي (يطابق حد الاسترداد)
  // افتراضات السيناريوهات (ثابتة ومعلنة، لا يغيّرها الموديل)
  SCEN: {
    conservative: { units_cap: 0.75, var_mult: 1.08, fixed_mult: 1.05, label: "المبيعات لا تزيد عن 75% من الأساسي، وتكلفة الوحدة +8%، والمصاريف الثابتة +5%" },
    base:         { units_cap: 1,    var_mult: 1,    fixed_mult: 1,    label: "الطلب المقدَّر من الموديل كما ورد في مصادره، بدون تعديل" },
    optimistic:   { units_floor: 1.1, units_cap: 1.35, var_mult: 0.98, fixed_mult: 1, label: "المبيعات بين 110% و135% من الأساسي، وتكلفة الوحدة −2%" }
  }
};

const AR_DIGITS = { "٠":"0","١":"1","٢":"2","٣":"3","٤":"4","٥":"5","٦":"6","٧":"7","٨":"8","٩":"9","۰":"0","۱":"1","۲":"2","۳":"3","۴":"4","۵":"5","۶":"6","۷":"7","۸":"8","۹":"9" };
export function toLatinDigits(s) {
  return String(s == null ? "" : s).replace(/[٠-٩۰-۹]/g, d => AR_DIGITS[d] || d);
}
export const num = (v, d = 0) => {
  if (v == null || v === "") return d;
  const cleaned = toLatinDigits(v).replace(/[,٬\s]/g, "");
  if (cleaned === "") return d;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : d;
};
export const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
export const round = (x) => Math.round(x);

export function niceRound(n) {
  const a = Math.abs(n);
  const step = a >= 200000 ? 5000 : a >= 50000 ? 1000 : a >= 10000 ? 500 : a >= 1000 ? 50 : 10;
  return Math.round(n / step) * step;
}

// هل الرقم مكتوب فعلاً داخل نص المصدر؟ (يتحمل الفواصل والأرقام العربية وكلمة «ألف»)
export function numberInText(n, text) {
  const v = Math.round(Number(n));
  if (!Number.isFinite(v) || v <= 0) return false;
  const t = toLatinDigits(text).replace(/[,٬،]/g, "").replace(/\s+/g, " ");
  const forms = new Set([String(v)]);
  if (v >= 1000 && v % 1000 === 0) {
    const k = String(v / 1000);
    forms.add(k + " ألف"); forms.add(k + "ألف"); forms.add(k + "k"); forms.add(k + "K");
  }
  for (const f of forms) {
    const esc = f.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = /^\d/.test(f) ? new RegExp("(?<![\\d.])" + esc + "(?![\\d])") : new RegExp(esc);
    if (re.test(t)) return true;
  }
  return false;
}

// يرجع فقط المصادر الموجودة فعلاً في مجمّع نتائج البحث (لا روابط من خيال الموديل)
export function resolveSources(idxList, pool) {
  const out = []; const seen = new Set();
  (Array.isArray(idxList) ? idxList : [idxList]).forEach(i => {
    const m = String(i == null ? "" : i).match(/\d+/);
    const n = m ? Number(m[0]) : NaN;
    const p = Number.isInteger(n) ? pool.find(x => x.i === n) : null;
    if (p && p.url && !seen.has(p.url)) { seen.add(p.url); out.push({ i: p.i, title: p.title, url: p.url, retrieved: p.retrieved }); }
  });
  return out;
}

export const BASIS_LABEL = {
  verified: "تم التحقق من المصدر",
  sourced: "تقدير مبني على مصدر",
  needs_quote: "يحتاج عرض سعر"
};
const BASIS_WEIGHT = { verified: 1, sourced: 0.65, needs_quote: 0.25 };

// كلمات عامة لا تكفي لإثبات أن السعر يخص هذا البند بالذات
export const GENERIC = new Set(["سعر","اسعار","أسعار","معدات","معدة","جهاز","اجهزة","أجهزة","ماكينة","آلة","الة","مولد","مولدات","كهرباء","شراء","تجهيز","ريال","سعودي","للبيع","جديد","مع","من","في","على","عدد","وحدة","قطعة","the","and","for","with"]);
export function nameTokens(name) {
  return [...new Set(toLatinDigits(name || "").toLowerCase().split(/[^\p{L}\p{N}.]+/u).filter(t => t.length >= 2 && !GENERIC.has(t)))];
}
// هل يذكر هذا النص اسم البند فعلاً؟ الأرقام/الموديلات في الاسم (مثل 15 أو LC13000) شرط إلزامي بحدود الكلمة،
// وباقي الكلمات يجب أن يطابق منها ~60% (حداً أدنى 2 إن كان في الاسم كلمتان فأكثر)
export function matchesName(seg, toks) {
  if (!toks.length) return true;
  const low = seg.toLowerCase();
  const has = (t) => /\d/.test(t) ? new RegExp("(?<![\\d.])" + t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?![\\d])").test(low) : low.includes(t);
  const digitToks = toks.filter(t => /\d/.test(t));
  if (digitToks.some(t => !has(t))) return false;
  const need = toks.length <= 1 ? 1 : Math.max(2, Math.ceil(toks.length * 0.6));
  return toks.filter(has).length >= need;
}
// هل الرقم مكتوب في نفس السطر/الفقرة التي تذكر البند؟ يمنع تحقق وهمي حين يصادف الرقم بنداً آخر في الصفحة
export function numberNearName(n, text, name, win = 120) {
  const toks = nameTokens(name);
  if (!toks.length) return numberInText(n, text);
  const v = Math.round(Number(n)); if (!Number.isFinite(v) || v <= 0) return false;
  const clean = toLatinDigits(text).replace(/[,٬،]/g, "").toLowerCase();
  const re = new RegExp("(?<![\\d.])" + String(v) + "(?![\\d])", "g");
  for (const line of clean.split(/\n+/)) {
    let m; re.lastIndex = 0;
    while ((m = re.exec(line))) {
      const seg = line.length <= 320 ? line : line.slice(Math.max(0, m.index - win), m.index + String(v).length + win);
      if (matchesName(seg, toks)) return true;
    }
  }
  return false;
}
const STALE_DAYS = 548;   // 18 شهراً
// تصنيف السعر لا يعتمد على ما يدّعيه الموديل: نتحقق من النص بأنفسنا (الرقم + قربه من اسم البند + حداثة المصدر)
export function gradePrice(amountCandidates, srcIdx, pool, name) {
  const sources = resolveSources(srcIdx, pool);
  if (!sources.length) return { basis: "needs_quote", sources: [] };
  const now = Date.now();
  const rows = sources.map(s => { const p = pool.find(x => x.i === s.i) || {}; return { text: p.text || "", published: p.published || null }; });
  const hit = rows.some(r => amountCandidates.some(a => numberNearName(a, r.text, name)));
  const anyFresh = rows.some(r => !r.published || (now - new Date(r.published).getTime()) / 86400000 <= STALE_DAYS);
  const stale = hit && !anyFresh;
  return { basis: hit && !stale ? "verified" : "sourced", sources, stale };
}

const SETUP_CATS = { equipment: "المعدات والأجهزة", fitout: "التجهيز والأثاث والديكور", rent_deposit: "الإيجار والتأمين", licenses: "التراخيص والرسوم", inventory: "المخزون الأولي", marketing: "التسويق والإطلاق", staff_setup: "التوظيف والتدريب", vehicles: "المركبات والأصول", digital: "المنصات والأنظمة", other: "أخرى" };
export const CAT_LABEL = SETUP_CATS;

// ───────────────────────── بناء الخطة ومطابقة رأس المال ─────────────────────────
// model = { setup:[{cat,name,qty,unit_price,scalable,src,vat,note}], monthly:[{cat,name,amount,scalable,src,note}],
//           unit:{product,price,var_cost,units:{low,base,high},elasticity}, min_scale, owner_hours }
export function sanitizeModel(m, diag) {
  const fail = (why) => { if (diag) diag.reason = why; return null; };
  if (!m || typeof m !== "object") return fail("الرد ليس كائناً صالحاً");
  // قبول أسماء بديلة شائعة يستعملها الموديل
  if (!Array.isArray(m.setup)) m = { ...m, setup: m.setup_items || m.startup || m.startup_costs || m.initial_costs || m.setup_costs };
  if (!Array.isArray(m.monthly)) m = { ...m, monthly: m.monthly_items || m.monthly_costs || m.fixed_costs || m.opex };
  if (!m.unit || typeof m.unit !== "object") m = { ...m, unit: m.unit_economics || m.revenue_unit || {} };
  const setup = (Array.isArray(m.setup) ? m.setup : []).map(it => ({
    cat: SETUP_CATS[it.cat] ? it.cat : "other",
    name: String(it.name || "").trim().slice(0, 90),
    qty: Math.max(1, Math.round(num(it.qty, 1))),
    unit_price: Math.max(0, num(it.unit_price != null ? it.unit_price : it.amount, 0)),
    scalable: !!it.scalable,
    src: Array.isArray(it.src) ? it.src : (it.src != null ? [it.src] : []),
    vat: ["incl", "excl", "unknown"].includes(it.vat) ? it.vat : "unknown",
    note: String(it.note || "").trim().slice(0, 160)
  })).filter(it => it.name && it.unit_price > 0);
  const monthly = (Array.isArray(m.monthly) ? m.monthly : []).map(it => ({
    cat: String(it.cat || "other").slice(0, 24),
    name: String(it.name || "").trim().slice(0, 90),
    amount: Math.max(0, num(it.amount, 0)),
    scalable: !!it.scalable,
    src: Array.isArray(it.src) ? it.src : (it.src != null ? [it.src] : []),
    note: String(it.note || "").trim().slice(0, 160)
  })).filter(it => it.name && it.amount > 0);
  const u = m.unit || {};
  let units = u.units || u.monthly_units || u.volume || {};
  if (typeof units === "number" || typeof units === "string") units = { base: units };
  if (Array.isArray(units)) units = { low: units[0], base: units[1] != null ? units[1] : units[0], high: units[2] };
  units = { low: units.low ?? units.conservative ?? units.min, base: units.base ?? units.mid ?? units.expected ?? units.medium, high: units.high ?? units.optimistic ?? units.max };
  if (!num(units.base, 0) && (num(units.low, 0) || num(units.high, 0))) units.base = num(units.low, 0) && num(units.high, 0) ? (num(units.low, 0) + num(units.high, 0)) / 2 : (num(units.low, 0) || num(units.high, 0));
  const unit = {
    product: String(u.product || "").trim().slice(0, 140),
    unit_name: String(u.unit_name || "وحدة").trim().slice(0, 30),
    price: Math.max(0, num(u.price, 0)),
    var_cost: Math.max(0, num(u.var_cost, 0)),
    units: { low: Math.max(0, num(units.low, 0)), base: Math.max(0, num(units.base, 0)), high: Math.max(0, num(units.high, 0)) },
    elasticity: clamp(num(u.elasticity, 0.7), 0.3, 1),
    demand_basis: String(u.demand_basis || "").trim().slice(0, 300),
    price_src: Array.isArray(u.price_src) ? u.price_src : (u.price_src != null ? [u.price_src] : [])
  };
  if (!setup.length) return fail("لا توجد بنود تأسيس بأسعار صالحة");
  if (!unit.price) return fail("سعر بيع الوحدة مفقود");
  if (!unit.units.base) return fail("عدد الوحدات الشهرية المتوقع مفقود");
  if (unit.units.low > unit.units.base) unit.units.low = unit.units.base;
  if (unit.units.high < unit.units.base) unit.units.high = unit.units.base;
  if (!unit.units.low) unit.units.low = Math.max(1, Math.round(unit.units.base * 0.6));
  if (!unit.units.high) unit.units.high = Math.round(unit.units.base * 1.35);
  return { setup, monthly, unit, min_scale: clamp(num(m.min_scale, RULES.MIN_SCALE_DOWN), 0.3, 1), staff: Math.max(0, Math.round(num(m.staff, 0))) };
}

function composeAt(model, K, f) {
  const setupItems = model.setup.map(it => {
    const qty = it.scalable ? Math.max(1, Math.round(it.qty * f)) : it.qty;
    // سعر «قبل الضريبة» يُضاف عليه 15%؛ «شامل» أو غير معروف يُؤخذ كما هو
    const eff = it.vat === "excl" ? it.unit_price * (1 + RULES.VAT) : it.unit_price;
    return { ...it, qty, unit_price: eff, quoted_price: it.unit_price, amount: Math.round(qty * eff) };
  });
  const monthlyItems = model.monthly.map(it => ({ ...it, amount: it.scalable ? niceRound(it.amount * f) : it.amount }));
  const setupTotal = setupItems.reduce((s, x) => s + x.amount, 0);
  const monthlyFixed = monthlyItems.reduce((s, x) => s + x.amount, 0);
  const workingCapital = RULES.RUNWAY_MONTHS * monthlyFixed;
  const reserve = Math.round(RULES.RESERVE_PCT * K);
  const total = setupTotal + workingCapital + reserve;
  return { f, setupItems, monthlyItems, setupTotal, monthlyFixed, workingCapital, reserve, total };
}

// يبحث عن أكبر حجم للمشروع يبقى داخل رأس المال (لا يتجاوزه أبداً) ويقترب من 100%
export function fitToCapital(model, K) {
  const hasScalable = model.setup.some(x => x.scalable);
  const lo = hasScalable ? model.min_scale : 1;
  const hi = hasScalable ? RULES.MAX_SCALE_UP : 1;
  let best = null;
  for (let f = lo; f <= hi + 1e-9; f += hasScalable ? 0.01 : 1) {
    const c = composeAt(model, K, Number(f.toFixed(2)));
    if (c.total <= K && (!best || c.total > best.total)) best = c;
  }
  if (!best) {
    const min = composeAt(model, K, lo);
    return { ok: false, reason: `أقل حجم ممكن للمشروع يحتاج ${Math.round(min.total).toLocaleString("en-US")} ريال وهو أكبر من رأس المال`, min_total: min.total };
  }
  return { ok: true, comp: best };
}

// ───────────────────────── السيناريوهات والتدفق النقدي ─────────────────────────
const RAMP = {
  conservative: [0.25, 0.35, 0.5, 0.6, 0.7, 0.8, 0.85, 0.9, 0.95],
  base: [0.4, 0.55, 0.7, 0.85, 0.95],
  optimistic: [0.6, 0.8, 0.95]
};
export const SCENARIO_LABEL = { conservative: "متحفظ", base: "أساسي", optimistic: "متفائل" };

export function scenarioInputs(model, comp) {
  const u = model.unit;
  const scaleUnits = Math.pow(comp.f, u.elasticity);
  const baseUnits = Math.max(1, Math.round(u.units.base * scaleUnits));
  const raw = { conservative: u.units.low, base: u.units.base, optimistic: u.units.high };
  const out = {};
  Object.keys(RULES.SCEN).forEach(k => {
    const r = RULES.SCEN[k];
    let units = Math.max(1, Math.round(raw[k] * scaleUnits));
    if (k === "conservative") units = Math.min(units, Math.max(1, Math.round(baseUnits * r.units_cap)));
    if (k === "optimistic") units = Math.min(Math.max(units, Math.round(baseUnits * r.units_floor)), Math.round(baseUnits * r.units_cap));
    out[k] = { units, price: u.price, var_cost: u.var_cost * r.var_mult, fixed: comp.monthlyFixed * r.fixed_mult, assumption: r.label };
  });
  return out;
}

export function computeScenarios(model, comp) {
  const inp = scenarioInputs(model, comp);
  const out = {};
  Object.keys(inp).forEach(k => {
    const i = inp[k];
    const revenue = i.units * i.price;
    const variable = i.units * i.var_cost;
    const gross = revenue - variable;
    const net = gross - i.fixed;
    out[k] = {
      units: i.units, revenue: round(revenue), variable_costs: round(variable), gross_profit: round(gross),
      fixed_costs: round(i.fixed), net_operating_profit: round(net),
      net_margin: revenue > 0 ? Number((net / revenue).toFixed(3)) : 0,
      gross_margin: revenue > 0 ? Number((gross / revenue).toFixed(3)) : 0,
      assumption: i.assumption
    };
  });
  const u = model.unit;
  const perUnit = u.price - u.var_cost;   // نقطة التعادل على التكاليف الأساسية (السيناريو الأساسي)
  const bepUnits = perUnit > 0 ? Math.ceil(comp.monthlyFixed / perUnit) : Infinity;
  return { scenarios: out, per_unit_margin: perUnit, breakeven_units: bepUnits, breakeven_revenue: Number.isFinite(bepUnits) ? round(bepUnits * u.price) : null };
}

// المخزون الأولي مدفوع مسبقاً من تكلفة الوحدة: يُسترد نقداً عند البيع ولا يُحتسب مرتين
export function cashFlow(model, comp, scen, K) {
  const inp = scenarioInputs(model, comp);
  const inventory = comp.setupItems.filter(x => x.cat === "inventory").reduce((a, x) => a + x.amount, 0);
  const investment = comp.setupTotal - inventory;   // ما يجب استرداده من الأرباح (دون المخزون)
  const res = {};
  Object.keys(inp).forEach(k => {
    const i = inp[k];
    const perUnit = i.price - i.var_cost;
    let cash = K - comp.setupTotal;
    let cum = 0, payback = null, minCash = cash, minMonth = 0, invLeft = inventory;
    const series = [];
    for (let m = 1; m <= RULES.HORIZON_MONTHS; m++) {
      const ramp = RAMP[k][m - 1] != null ? RAMP[k][m - 1] : 1;
      const net = i.units * ramp * perUnit - i.fixed;         // الربح التشغيلي (تكلفة الوحدة محسوبة كاملة)
      const fromStock = Math.min(invLeft, i.units * ramp * i.var_cost); // جزء التكلفة المدفوع سابقاً من المخزون الأولي
      invLeft -= fromStock;
      cash += net + fromStock; cum += net;
      if (cash < minCash) { minCash = cash; minMonth = m; }
      if (payback === null && cum >= investment) payback = m;
      if (m <= 24) series.push({ m, cash: round(cash), cum_profit: round(cum) });
    }
    res[k] = { payback_months: payback, min_cash: round(minCash), min_cash_month: minMonth, series, survives: minCash >= 0, reserve_breached: minCash < comp.reserve, investment_to_recover: round(investment) };
  });
  return res;
}

// ───────────────────────── التحقق (Validation Engine) ─────────────────────────
export function validatePlan(plan, K, ctx = {}) {
  const problems = [];
  const warnings = [];
  const sumItems = plan.budget.setup_items.reduce((s, x) => s + x.amount, 0);
  if (Math.abs(sumItems - plan.budget.setup_total) > 1) problems.push("مجموع بنود التأسيس لا يطابق الإجمالي");
  if (plan.budget.used > K + 0.5) problems.push("الخطة تتجاوز رأس المال");
  if (Math.abs(plan.budget.used + plan.budget.remaining - K) > 1) problems.push("المستخدم + المتبقي لا يساوي رأس المال");
  if (plan.budget.reserve <= 0) problems.push("لا يوجد احتياطي طوارئ");
  const base = plan.financials.scenarios.base;
  if (!(base.net_operating_profit > 0)) problems.push("الربح التشغيلي في السيناريو الأساسي غير موجب");
  if (base.net_margin > RULES.MAX_BASE_MARGIN) problems.push("هامش الربح المفترض غير واقعي");
  const cap = ctx.marginCap || 0.45;
  if (base.net_margin > cap) warnings.push(`هامش الربح الصافي المفترض (${Math.round(base.net_margin * 100)}%) أعلى من متوسط هذا النوع من الأنشطة، يحتاج مراجعة`);
  const pb = plan.financials.cashflow.base.payback_months;
  if (pb === null || pb > RULES.MAX_PAYBACK_MONTHS) problems.push("مدة استرداد الاستثمار أطول من 5 سنوات");
  if (plan.verification.sourced_share < RULES.MIN_SOURCED_SHARE) warnings.push("معظم الأسعار تحتاج عرض سعر فعلي (المدعوم بمصدر " + Math.round(plan.verification.sourced_share * 100) + "% فقط من الميزانية). تأكد منها قبل أي التزام.");
  if (plan.financials.cashflow.conservative.survives && plan.financials.cashflow.conservative.reserve_breached) warnings.push("في السيناريو المتحفظ يُستهلك جزء من احتياطي الطوارئ");
  if (!plan.financials.cashflow.conservative.survives) warnings.push("في السيناريو المتحفظ قد تنفد السيولة في بداية التشغيل: ابدأ بأقل نفقات ثابتة");
  if (plan.budget.usage < RULES.MIN_USE) warnings.push(`الخطة الأساسية تستخدم ${Math.round(plan.budget.usage * 100)}% فقط من رأس المال؛ الباقي سيولة احتياطية أو توسّع تدريجي لاحق، ولم نضف مصروفات لاستهلاكه`);
  return { ok: problems.length === 0, problems, warnings };
}

// ───────────────────────── الدرجة من 100 ─────────────────────────
export function scorePlan(plan, ctx = {}) {
  const b = [];
  const usage = plan.budget.usage;
  // 1) ملاءمة رأس المال /25
  let p1 = usage >= 0.75 ? 25 : usage >= 0.6 ? 20 : usage >= 0.45 ? 14 : usage >= 0.3 ? 8 : 4;
  b.push({ key: "capital_fit", label: "ملاءمة رأس المال", points: p1, max: 25, reason: `تستخدم الخطة ${Math.round(usage * 100)}% من رأس المال` });
  // 2) الطلب وحجم السوق /20 (الأدلة المرتبطة بمصادر + تقييم الموديل)
  const ev = Math.min(3, ctx.evidenceCount || 0);
  const dem = clamp(num(ctx.demand, 3), 1, 5);
  const p2 = Math.round(ev * 4 + (dem - 1) * 2); // حتى 12 + 8
  b.push({ key: "demand", label: "الطلب وحجم السوق", points: Math.min(20, p2), max: 20, reason: `${ev} مصادر تثبت وجود النشاط، وقوة الطلب ${dem} من 5` });
  // 3) واقعية التكاليف /20
  const sh = plan.verification.weighted_share;
  const p3 = Math.round(20 * sh);
  b.push({ key: "cost_realism", label: "واقعية التكاليف", points: p3, max: 20, reason: `${Math.round(plan.verification.sourced_share * 100)}% من الميزانية مدعوم بمصادر (${Math.round(plan.verification.verified_share * 100)}% مطابقة حرفية)` });
  // 4) إمكانية التنفيذ /15
  let p4 = 0, r4 = [];
  if ((ctx.permits || 0) > 0) { p4 += 4; r4.push("التراخيص محددة"); }
  if ((ctx.suppliers || 0) > 0) { p4 += 4; r4.push("موردون بروابط"); }
  if ((ctx.steps || 0) >= 4) { p4 += 3; r4.push("خطوات التأسيس واضحة"); }
  if (ctx.operatorFit) { p4 += 2; r4.push("يناسب طريقة التشغيل المطلوبة"); }
  if (plan.operation.staff <= 3) { p4 += 2; r4.push("فريق صغير"); }
  b.push({ key: "feasibility", label: "إمكانية التنفيذ", points: Math.min(15, p4), max: 15, reason: r4.join("، ") || "معلومات التنفيذ محدودة" });
  // 5) الربحية والتدفق النقدي /10
  const pb = plan.financials.cashflow.base.payback_months || 99;
  let p5 = pb <= 12 ? 10 : pb <= 24 ? 8 : pb <= 36 ? 5 : pb <= 48 ? 3 : 1;
  if (!plan.financials.cashflow.conservative.survives) p5 = Math.max(0, p5 - 3);
  b.push({ key: "profitability", label: "الربحية والتدفق النقدي", points: p5, max: 10, reason: `استرداد رأس المال في السيناريو الأساسي خلال نحو ${pb} شهراً` });
  // 6) المنافسة والمخاطر /10
  const comp = clamp(num(ctx.competition, 3), 1, 5); // 1 = منافسة خفيفة، 5 = شديدة
  const warn = (ctx.warnings || []).length;
  let p6 = Math.round(10 - (comp - 1) * 1.5 - Math.min(3, warn));
  b.push({ key: "risk", label: "المنافسة والمخاطر", points: clamp(p6, 0, 10), max: 10, reason: `شدة المنافسة ${comp} من 5${warn ? `، و${warn} تنبيه في الخطة` : ""}` });
  const total = b.reduce((s, x) => s + x.points, 0);
  return { total: Math.min(100, total), breakdown: b };
}

// ───────────────────────── تجميع الخطة كاملة ─────────────────────────
export function buildPlan(rawModel, K, pool, ctx = {}) {
  const diag = {};
  const model = sanitizeModel(rawModel, diag);
  if (!model) return { ok: false, reason: "نموذج مالي غير مكتمل: " + (diag.reason || "") };
  const fit = fitToCapital(model, K);
  if (!fit.ok) return { ok: false, reason: fit.reason };
  const comp = fit.comp;

  // تصنيف الأسعار بالتحقق الفعلي من نص المصدر
  const setup_items = comp.setupItems.map(it => {
    const g = gradePrice([it.quoted_price, it.unit_price, it.amount], it.src, pool, it.name);
    return { cat: it.cat, cat_label: CAT_LABEL[it.cat], name: it.name, qty: it.qty, quoted_price: round(it.quoted_price), vat_added: it.vat === "excl", unit_price: round(it.unit_price), amount: round(it.amount), vat: it.vat, basis: g.basis, basis_label: BASIS_LABEL[g.basis], sources: g.sources, note: it.note };
  });
  const monthly_items = comp.monthlyItems.map(it => {
    const g = gradePrice([it.amount], it.src, pool, it.name);
    return { cat: it.cat, name: it.name, amount: round(it.amount), basis: g.basis, basis_label: BASIS_LABEL[g.basis], sources: g.sources, note: it.note };
  });
  const priceGrade = gradePrice([model.unit.price], model.unit.price_src, pool, model.unit.product || model.unit.unit_name);

  const setup_total = setup_items.reduce((s, x) => s + x.amount, 0);
  const working_capital = comp.workingCapital;
  const used = setup_total + working_capital + comp.reserve;
  const remaining = K - used;
  const usage = used / K;

  // حصة الميزانية المدعومة بمصادر (بنود التأسيس + المصاريف الشهرية × مدة التشغيل)
  const weights = [];
  setup_items.forEach(x => weights.push([x.amount, x.basis]));
  monthly_items.forEach(x => weights.push([x.amount * RULES.RUNWAY_MONTHS, x.basis]));
  const wTotal = weights.reduce((s, [a]) => s + a, 0) || 1;
  const sourced_share = weights.filter(([, b]) => b !== "needs_quote").reduce((s, [a]) => s + a, 0) / wTotal;
  const verified_share = weights.filter(([, b]) => b === "verified").reduce((s, [a]) => s + a, 0) / wTotal;
  const weighted_share = weights.reduce((s, [a, b]) => s + a * BASIS_WEIGHT[b], 0) / wTotal;

  const sc = computeScenarios(model, comp);
  const cf = cashFlow(model, comp, sc.scenarios, K);

  const plan = {
    scale_factor: comp.f,
    budget: {
      capital: K, setup_items, setup_total: round(setup_total),
      monthly_items, monthly_fixed: round(comp.monthlyFixed),
      working_capital: round(working_capital), working_capital_months: RULES.RUNWAY_MONTHS,
      reserve: round(comp.reserve), used: round(used), remaining: round(remaining), usage: Number(usage.toFixed(4))
    },
    operation: { staff: model.staff, unit_name: model.unit.unit_name, product: model.unit.product, price: model.unit.price, var_cost: model.unit.var_cost, demand_basis: model.unit.demand_basis, price_basis: priceGrade.basis, price_basis_label: BASIS_LABEL[priceGrade.basis], price_sources: priceGrade.sources },
    financials: {
      scenarios: sc.scenarios, per_unit_margin: sc.per_unit_margin,
      breakeven_units: sc.breakeven_units, breakeven_revenue: sc.breakeven_revenue,
      cashflow: cf, payback_months: cf.base.payback_months,
      formulas: [
        "الربح التشغيلي الشهري = (عدد الوحدات × سعر الوحدة) − (عدد الوحدات × تكلفة الوحدة المتغيرة) − المصاريف الثابتة الشهرية",
        "نقطة التعادل (وحدات) = المصاريف الثابتة الشهرية ÷ (سعر الوحدة − تكلفة الوحدة المتغيرة)",
        "الاسترداد = أول شهر يبلغ فيه مجموع الأرباح التشغيلية التراكمية تكلفة التأسيس (دون المخزون الأولي لأنه يُسترد بالبيع)، مع نمو تدريجي في الأشهر الأولى",
        `رأس المال العامل = ${RULES.RUNWAY_MONTHS} أشهر من المصاريف الثابتة، والاحتياطي = ${Math.round(RULES.RESERVE_PCT * 100)}% من رأس المال`,
        "الأسعار المعلنة «قبل الضريبة» أُضيفت عليها ضريبة القيمة المضافة 15% في الميزانية، وأسعار البيع تُعامل كصافي إيراد بعد الضريبة",
        "الربح المعروض تشغيلي قبل راتب المالك وقبل الزكاة والضريبة"
      ]
    },
    verification: {
      sourced_share: Number(sourced_share.toFixed(3)), verified_share: Number(verified_share.toFixed(3)), weighted_share: Number(weighted_share.toFixed(3)),
      verified_items: setup_items.filter(x => x.basis === "verified").length + monthly_items.filter(x => x.basis === "verified").length,
      sourced_items: setup_items.filter(x => x.basis === "sourced").length + monthly_items.filter(x => x.basis === "sourced").length,
      quote_items: setup_items.filter(x => x.basis === "needs_quote").length + monthly_items.filter(x => x.basis === "needs_quote").length
    }
  };
  const v = validatePlan(plan, K, ctx);
  if (!v.ok) return { ok: false, reason: v.problems.join("؛ "), plan };
  plan.validation = { passed: true, warnings: v.warnings };
  const s = scorePlan(plan, { ...ctx, warnings: v.warnings });
  plan.score = s.total; plan.score_breakdown = s.breakdown;
  return { ok: true, plan };
}

// ───────────────────────── التنويع ─────────────────────────
export function pickDiverse(items, n) {
  const sorted = [...items].sort((a, b) => b.score - a.score);
  const out = []; const types = new Set();
  for (const it of sorted) { if (out.length >= n) break; if (!types.has(it.model_type)) { out.push(it); types.add(it.model_type); } }
  for (const it of sorted) { if (out.length >= n) break; if (!out.includes(it) && it.score >= 60) out.push(it); }
  return out.sort((a, b) => b.score - a.score);
}

export function fitLabel(usage) {
  return usage >= 0.9 ? "مطابقة ممتازة" : usage >= 0.8 ? "مطابقة جيدة" : usage >= 0.65 ? "مطابقة جزئية" : "مطابقة ضعيفة";
}
