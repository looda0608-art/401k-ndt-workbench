/*!
 * LoodaNDT — 401(k) Nondiscrimination Testing engine (browser-local, no network).
 * Plan year 2025 / 2026 statutory limits (IRS Notice 2024-80 / Notice 2025-67).
 *
 * Modules: HCE (§414(q)) · Key employee (§416(i)) · Eligibility · ADR/ACR
 * (§1.401(k)-2(a)(2) nearest 0.01%p) · ADP (3-band limit) · ACP · Two-step leveling
 * (Notice 97-2 / §1.401(k)-2(b)(2)) · §414(v) catch-up recharacterization ·
 * Top-Heavy (§416) · Coverage (§410(b) ratio percentage) · §402(g) / §415(c) ·
 * Deadlines & §4979 excise (Form 5330) · Fix options (QNEC uniform / bottom-up,
 * safe harbor) · Census validation.
 *
 * All money is handled in integer cents; all rates in basis points (1 bp = 0.01%p)
 * unless a value is explicitly named "*BpExact" (fractional basis points used only
 * inside the percentage-leveling step).
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.LoodaNDT = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var VERSION = '1.0.0';
  var BASIS_DATE = '2026-12-18';

  /* ────────────────────────── 2025 / 2026 limits ────────────────────────── */
  var LIMITS = {
    2025: {
      year: 2025,
      deferral: 23500,          // §402(g) elective deferral limit
      catchUp: 7500,            // §414(v) age 50+
      catchUp6063: 11250,       // §414(v) age 60-63 (SECURE 2.0 §109)
      dc415: 70000,             // §415(c) annual additions
      compCap: 350000,          // §401(a)(17)
      hce: 155000,              // §414(q)(1)(B) — look-back year 2024 pay is tested against the 2024 limit ($155,000)
      keyOfficer: 230000,       // §416(i)(1)(A)(i)
      key1pct: 150000,          // §416(i)(1)(A)(ii) >1% owner threshold
      ssWageBase: 176100,
      rothCatchUp: 145000,      // SECURE 2.0 §603 FICA-wage threshold (2025)
      source: 'IRS Notice 2024-80'
    },
    2026: {
      year: 2026,
      deferral: 24500,
      catchUp: 8000,
      catchUp6063: 11250,
      dc415: 72000,
      compCap: 360000,
      hce: 160000,
      keyOfficer: 235000,
      key1pct: 150000,
      ssWageBase: 184500,
      rothCatchUp: 150000,
      source: 'IRS Notice 2025-67'
    }
  };

  var DEFAULT_PLAN = {
    year: 2026,
    nhceMethod: 'current',     // 'current' | 'prior'
    priorNhceAdpPct: 0,        // % points, used with prior-year method
    priorNhceAcpPct: 0,
    topPaidElection: false,
    capComp: true,
    minAge: 21,
    serviceHours: 1000,
    excludedClasses: '',
    catchUpAllowed: true,
    autoCatchUp: true,
    eaca: false,
    qnecInAdp: false,
    topHeavySafeHarbor: false,
    topHeavyBasis: 'auto',     // 'auto' | 'balance' | 'contrib'
    correctionDate: ''         // ISO YYYY-MM-DD; blank = corrected by the 2½-month deadline
  };

  /* ────────────────────────── integer helpers ────────────────────────── */
  /** floor(num/den + 0.5) for non-negative integers. */
  function halfUpDiv(num, den) {
    if (den <= 0) return 0;
    return Math.floor((num * 2 + den) / (2 * den));
  }
  /** cents / comp -> basis points (0.01%p), round half up. */
  function bpFromRatio(cents, compCents) {
    if (compCents <= 0) return 0;
    return halfUpDiv(cents * 10000, compCents);
  }
  /** average of integer bp values, rounded half up to the nearest bp. */
  function avgBp(list) {
    if (!list.length) return 0;
    var s = 0;
    for (var i = 0; i < list.length; i++) s += list[i];
    return halfUpDiv(s, list.length);
  }
  /** percentage points (e.g. 3.5) -> bp with half-up, avoiding float drift. */
  function pctToBp(pct) {
    var n = Number(pct);
    if (!isFinite(n) || n < 0) n = 0;
    return Math.floor(n * 100 + 0.5 + 1e-9);
  }
  function bpToPct(bp) { return bp / 100; }

  /** §401(k)(3)(A)(ii) / §401(m)(2)(A) statutory limit on the HCE average. */
  function statLimitBp(nhceBp) {
    if (nhceBp <= 200) return nhceBp * 2;
    if (nhceBp <= 800) return nhceBp + 200;
    // 1.25 x, rounded DOWN: an HCE average held in whole bp satisfies "not more than 1.25 x NHCE" only up to floor()
    return Math.floor((nhceBp * 5) / 4);
  }
  /** smallest NHCE bp whose statutory limit is at least hceBp. */
  function requiredNhceBp(hceBp) {
    if (hceBp <= 0) return 0;
    if (hceBp <= 400) return Math.ceil(hceBp / 2);
    if (hceBp <= 1000) return hceBp - 200;
    // smallest n with floor(1.25 n) >= hceBp  →  ceil(4h / 5)
    return Math.ceil((4 * hceBp) / 5);
  }

  /* ────────────────────────── two-step leveling ────────────────────────── */
  /**
   * items: [{ id, bp, dollars, comp }]  (one per HCE)
   * limitBp: allowed HCE average in bp.
   * Returns:
   *  - pass
   *  - totalExcessBpSum  (Σbp - limit*n)
   *  - step1[]: per-HCE leveled bp (may be fractional) and dollar reduction
   *  - totalExcess: total excess contribution dollars in cents (Notice 97-2 step 2 input)
   *  - refunds[]: per-HCE corrective distribution in cents (dollar leveling, step 3-4)
   */
  function leveling(items, limitBp) {
    var n = items.length;
    var res = { pass: true, totalExcessBpSum: 0, step1: [], totalExcess: 0, refunds: [] };
    if (!n) return res;
    var sumBp = 0, i;
    for (i = 0; i < n; i++) sumBp += items[i].bp;
    var excess = sumBp - limitBp * n;
    res.totalExcessBpSum = excess;
    if (excess <= 0) {
      res.step1 = items.map(function (x) { return { id: x.id, leveledBp: x.bp, reductionCents: 0 }; });
      res.refunds = items.map(function (x) { return { id: x.id, cents: 0 }; });
      return res;
    }
    res.pass = false;

    // ── Step 1: percentage leveling (highest ADR down toward the next-highest ADR) ──
    var order = items.slice().sort(function (a, b) {
      return b.bp - a.bp || b.comp - a.comp || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    });
    var leveled = {};
    var remaining = excess;
    var group = [order[0]];
    var level = order[0].bp;
    var idx = 1;
    while (remaining > 0) {
      var next = idx < n ? order[idx].bp : 0;
      var cap = (level - next) * group.length;
      if (remaining >= cap) {
        for (i = 0; i < group.length; i++) leveled[group[i].id] = next;
        remaining -= cap;
        if (next === 0) break;
        while (idx < n && order[idx].bp === next) { group.push(order[idx]); idx++; }
        level = next;
      } else {
        var per = remaining / group.length; // fractional bp allowed here only
        for (i = 0; i < group.length; i++) leveled[group[i].id] = level - per;
        remaining = 0;
      }
    }
    var totalExcess = 0;
    var step1 = [];
    for (i = 0; i < n; i++) {
      var it = items[i];
      var lv = (leveled[it.id] !== undefined) ? leveled[it.id] : it.bp;
      var reduction = 0;
      if (leveled[it.id] !== undefined && lv < it.bp) { // only HCEs whose ratio was actually reduced carry a Step-1 amount
        var target = halfUpDiv(it.comp * Math.round(lv * 10000), 100000000); // comp * lv / 10000, cents, half up (lv may be fractional)
        reduction = it.dollars - target;
        if (reduction < 0) reduction = 0;
        if (reduction > it.dollars) reduction = it.dollars;
      }
      totalExcess += reduction;
      step1.push({ id: it.id, leveledBp: lv, reductionCents: reduction });
    }
    res.step1 = step1;
    res.totalExcess = totalExcess;

    // ── Step 2: dollar leveling — distribute totalExcess from the highest dollar contribution ──
    var byDollar = items.slice().sort(function (a, b) {
      return b.dollars - a.dollars || b.comp - a.comp || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    });
    var refunds = {};
    for (i = 0; i < n; i++) refunds[items[i].id] = 0;
    var left = totalExcess;
    var grp = [byDollar[0]];
    var dLevel = byDollar[0].dollars;
    var j = 1;
    while (left > 0) {
      var dNext = j < n ? byDollar[j].dollars : 0;
      var dCap = (dLevel - dNext) * grp.length;
      if (left >= dCap) {
        for (i = 0; i < grp.length; i++) refunds[grp[i].id] += (dLevel - dNext);
        left -= dCap;
        if (dNext === 0) break;
        while (j < n && byDollar[j].dollars === dNext) { grp.push(byDollar[j]); j++; }
        dLevel = dNext;
      } else {
        var q = Math.floor(left / grp.length);
        var r = left - q * grp.length;
        var tie = grp.slice().sort(function (a, b) { return a.id < b.id ? -1 : a.id > b.id ? 1 : 0; });
        for (i = 0; i < tie.length; i++) refunds[tie[i].id] += q + (i < r ? 1 : 0);
        left = 0;
      }
    }
    res.refunds = items.map(function (x) { return { id: x.id, cents: refunds[x.id] }; });
    return res;
  }

  /* ────────────────────────── census validation helpers ────────────────────────── */
  function parseYesNo(v) {
    if (v === true) return true;
    if (v === false) return false;
    if (v === null || v === undefined) return null;
    var s = String(v).trim().toLowerCase();
    if (!s) return null;
    if (s === 'y' || s === 'yes' || s === 'true' || s === '1' || s === 'x') return true;
    if (s === 'n' || s === 'no' || s === 'false' || s === '0') return false;
    return null;
  }

  function classExcluded(classification, excludedCsv) {
    if (!excludedCsv) return false;
    var cls = String(classification || '').toLowerCase();
    if (!cls) return false;
    var parts = String(excludedCsv).split(/[,;|]/);
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i].trim().toLowerCase();
      if (p && cls.indexOf(p) >= 0) return true;
    }
    return false;
  }

  /* ────────────────────────── main computation ────────────────────────── */
  function normalizePlan(planIn) {
    var p = {};
    for (var k in DEFAULT_PLAN) p[k] = (planIn && planIn[k] !== undefined) ? planIn[k] : DEFAULT_PLAN[k];
    if (!LIMITS[p.year]) p.year = 2026;
    p.year = Number(p.year);
    p.minAge = Number(p.minAge) || 0;
    p.serviceHours = Number(p.serviceHours) || 0;
    p.priorNhceAdpPct = Number(p.priorNhceAdpPct) || 0;
    p.priorNhceAcpPct = Number(p.priorNhceAcpPct) || 0;
    return p;
  }

  /**
   * classify(plan, employees) → participants[] with HCE / key / eligibility flags.
   * employees: normalized census records (see census-parser.js buildEmployees)
   */
  function classify(plan, employees) {
    var lim = LIMITS[plan.year];
    var byId = {};
    var i;
    for (i = 0; i < employees.length; i++) byId[employees[i].id] = employees[i];

    // top-paid group (top 20% by compensation, excludable employees removed)
    var topPaid = null;
    if (plan.topPaidElection) {
      var pool = employees.filter(function (e) {
        if (classExcluded(e.classification, plan.excludedClasses)) return false;
        if (e.age != null && e.age < plan.minAge) return false;
        if (e.hours != null && plan.serviceHours > 0 && e.hours < plan.serviceHours) return false;
        return true;
      });
      // ranked on look-back-year pay (§414(q)(3)); current-year pay only where no prior-year figure exists
      var lookbackPay = function (x) { return x.priorCompCents != null ? x.priorCompCents : x.compCents; };
      pool.sort(function (a, b) { return (lookbackPay(b) - lookbackPay(a)) || (a.id < b.id ? -1 : 1); });
      var topN = Math.max(1, Math.ceil(pool.length * 0.2));
      topPaid = {};
      for (i = 0; i < topN && i < pool.length; i++) topPaid[pool[i].id] = true;
    }

    // officer slots: lesser of 50 or 10% of all employees, at least 3
    var maxOfficers = Math.min(50, Math.max(3, Math.floor(employees.length * 0.10)));
    var officers = employees.filter(function (e) {
      return e.officer && ((e.priorCompCents != null ? e.priorCompCents : e.compCents) / 100) > lim.keyOfficer;
    });
    officers.sort(function (a, b) {
      var ca = (a.priorCompCents != null ? a.priorCompCents : a.compCents);
      var cb = (b.priorCompCents != null ? b.priorCompCents : b.compCents);
      return cb - ca || (a.id < b.id ? -1 : 1);
    });
    var officerSet = {};
    for (i = 0; i < Math.min(officers.length, maxOfficers); i++) officerSet[officers[i].id] = true;

    var out = [];
    for (i = 0; i < employees.length; i++) {
      var e = employees[i];
      // §318 family attribution (one level): related employee's direct ownership is attributed.
      var own = Number(e.ownershipPct) || 0;
      if (e.relatedTo && byId[e.relatedTo] && byId[e.relatedTo] !== e) {
        own = Math.min(100, own + (Number(byId[e.relatedTo].ownershipPct) || 0));
      }
      var owner5 = own > 5;
      var owner1 = own > 1;
      var compForHce = (e.priorCompCents != null ? e.priorCompCents : e.compCents) / 100;
      // hired during the plan year with no prior-year figure: there is no look-back-year pay to test (§414(q)(1)(B)),
      // so current-year pay must not make this person an HCE
      var hireYr = /(\d{4})/.exec(String(e.hireDate || ''));
      var newHireNoLookback = e.priorCompCents == null && !!hireYr && Number(hireYr[1]) === plan.year;
      if (newHireNoLookback) compForHce = 0;
      var compHce = compForHce > lim.hce;
      var hceByComp = compHce && (!plan.topPaidElection || !!(topPaid && topPaid[e.id]));
      var hce = !!(owner5 || hceByComp);
      var key = owner5 || (owner1 && compForHce > lim.key1pct) || !!officerSet[e.id];

      var excluded = classExcluded(e.classification, plan.excludedClasses);
      var eligible;
      if (e.eligibleOverride === 'Y') eligible = true;
      else if (e.eligibleOverride === 'N') eligible = false;
      else {
        eligible = !excluded;
        if (e.age != null && e.age < plan.minAge) eligible = false;
        if (plan.serviceHours > 0 && e.hours != null && e.hours < plan.serviceHours) eligible = false;
        if (e.hours === 0) eligible = false;
      }
      // an HCE who is otherwise excludable only by age / service is still included in the ADP test (§410(b)(4)(B)) —
      // but an explicit Eligible = N on the census always wins
      var hceForced = false;
      if (hce && !excluded && e.hours !== 0 && e.eligibleOverride !== 'N' && !eligible) { eligible = true; hceForced = true; }

      out.push({
        id: e.id,
        age: e.age,
        eligible: eligible,
        eligibleOverride: e.eligibleOverride || '',
        hceForcedEligible: hceForced,
        newHireNoLookback: newHireNoLookback,
        excluded: excluded,
        hce: hce,
        key: key,
        hceReason: owner5 ? 'owner5' : hceByComp ? 'comp' : '',
        keyReason: owner5 ? 'owner5' : (owner1 && compForHce > lim.key1pct) ? 'owner1' : officerSet[e.id] ? 'officer' : '',
        ownershipPct: own,
        officer: !!e.officer,
        classification: e.classification || '',
        compCents: e.compCents,
        priorCompCents: e.priorCompCents,
        compForHce: compForHce,
        hours: e.hours,
        hireDate: e.hireDate || '',
        terminationDate: e.terminationDate || '',
        preTaxCents: e.preTaxCents,
        rothCents: e.rothCents,
        catchUpCents: e.catchUpCents,
        matchCents: e.matchCents,
        nonelectiveCents: e.nonelectiveCents,
        afterTaxCents: e.afterTaxCents,
        balanceCents: e.balanceCents,
        relatedTo: e.relatedTo || '',
        relationship: e.relationship || ''
      });
    }
    return out;
  }

  function computeAll(planIn, employeesIn) {
    var plan = normalizePlan(planIn);
    var lim = LIMITS[plan.year];
    var employees = employeesIn || [];
    var ps = classify(plan, employees);
    var i;

    var compCapCents = plan.capComp ? lim.compCap * 100 : Infinity;

    /* ── per-participant ratios, catch-up treatment, 402(g), 415(c) ── */
    var c402g = lim.deferral * 100;
    var reclassRows = [];
    for (i = 0; i < ps.length; i++) {
      var p = ps[i];
      var testingComp = plan.capComp ? Math.min(p.compCents, compCapCents) : p.compCents;
      p.testingCompCents = testingComp;
      p.compCapped = plan.capComp && p.compCents > compCapCents;

      var age = p.age;
      var cuLimit = 0;
      if (plan.catchUpAllowed && age != null) {
        if (age >= 60 && age <= 63) cuLimit = lim.catchUp6063 * 100;
        else if (age >= 50) cuLimit = lim.catchUp * 100;
      }
      var regular = p.preTaxCents + p.rothCents;
      var totalDeferral = regular + p.catchUpCents;
      var designatedUsed = Math.min(p.catchUpCents, cuLimit);
      var remainingCap = cuLimit - designatedUsed;
      var overLimit = Math.max(0, regular - c402g);
      var autoCU = (plan.autoCatchUp && remainingCap > 0) ? Math.min(overLimit, remainingCap) : 0;
      var effectiveCU = designatedUsed + autoCU;
      p.catchUpLimitCents = cuLimit;
      p.effectiveCatchUpCents = effectiveCU;
      p.catchUpCapacityCents = cuLimit - effectiveCU;
      p.totalDeferralCents = totalDeferral;
      p.adpNumeratorCents = totalDeferral - effectiveCU; // elective deferrals counted in ADP (catch-up excluded)

      // QNEC counted in ADP (optional plan election, capped at 5% of testing comp)
      p.qnecCountedCents = 0;
      if (plan.qnecInAdp && testingComp > 0) {
        p.qnecCountedCents = Math.min(p.nonelectiveCents, halfUpDiv(testingComp * 500, 10000));
        p.adpNumeratorCents += p.qnecCountedCents;
      }
      p.acrNumeratorCents = p.matchCents + p.afterTaxCents;

      p.adrBp = testingComp > 0 ? bpFromRatio(p.adpNumeratorCents, testingComp) : 0;
      p.acrBp = testingComp > 0 ? bpFromRatio(p.acrNumeratorCents, testingComp) : 0;

      p.excess402gCents = Math.max(0, totalDeferral - c402g - effectiveCU);
      var annualAdditions = (totalDeferral - effectiveCU) + p.matchCents + p.nonelectiveCents + p.afterTaxCents;
      p.annualAdditionsCents = annualAdditions;
      var limit415 = Math.min(lim.dc415 * 100, p.compCents);
      p.limit415Cents = limit415;
      p.excess415Cents = Math.max(0, annualAdditions - limit415);

      // SECURE 2.0 §603: Roth catch-up mandatory when prior-year FICA wages exceed the threshold
      // (not in force before 2026 — administrative transition period, Notice 2023-62)
      p.rothCatchUpRequired = !!(lim.year >= 2026 && lim.rothCatchUp && p.compForHce > lim.rothCatchUp && age != null && age >= 50);
    }

    var testPop = ps.filter(function (x) { return x.eligible && x.testingCompCents > 0; });
    var nhce = testPop.filter(function (x) { return !x.hce; });
    var hce = testPop.filter(function (x) { return x.hce; });

    /* ── ADP test ── */
    var adp = runTest('ADP', plan, lim, nhce, hce, 'adrBp', 'adpNumeratorCents',
      plan.nhceMethod === 'prior' ? pctToBp(plan.priorNhceAdpPct) : null);
    /* ── ACP test ── */
    var acpApplicable = testPop.some(function (x) { return x.acrNumeratorCents > 0; });
    var acp = runTest('ACP', plan, lim, nhce, hce, 'acrBp', 'acrNumeratorCents',
      plan.nhceMethod === 'prior' ? pctToBp(plan.priorNhceAcpPct) : null);
    acp.applicable = acpApplicable;
    if (!acpApplicable) {
      acp.pass = true; acp.hceAdpBp = acp.hceAdpBp || 0; acp.limitBp = acp.limitBp || 0;
      acp.excess = { totalExcess: 0, refunds: [], step1: [], totalExcessBpSum: 0, pass: true };
    }

    /* ── catch-up recharacterization (ADP only, §414(v)) ── */
    var rechar = [];
    var recharTotal = 0;
    var adpRefundMap = {};
    if (!adp.pass && adp.excess) {
      for (i = 0; i < adp.excess.refunds.length; i++) adpRefundMap[adp.excess.refunds[i].id] = adp.excess.refunds[i].cents;
    }
    var byIdP = {};
    for (i = 0; i < ps.length; i++) byIdP[ps[i].id] = ps[i];
    if (!adp.pass && plan.catchUpAllowed) {
      var hceIds = hce.map(function (x) { return x.id; });
      for (i = 0; i < hceIds.length; i++) {
        var hid = hceIds[i];
        var refund = adpRefundMap[hid] || 0;
        var hp = byIdP[hid];
        if (refund > 0 && hp.catchUpCapacityCents > 0) {
          var rc = Math.min(refund, hp.catchUpCapacityCents);
          rechar.push({
            id: hid, recharacterizedCents: rc, distributedCents: refund - rc,
            rothRequired: !!hp.rothCatchUpRequired, capacityCents: hp.catchUpCapacityCents
          });
          recharTotal += rc;
          adpRefundMap[hid] = refund - rc;
        }
      }
    }
    var adpRefundsFinal = [];
    for (i = 0; i < (adp.excess ? adp.excess.refunds.length : 0); i++) {
      var rr = adp.excess.refunds[i];
      adpRefundsFinal.push({ id: rr.id, cents: adpRefundMap[rr.id] || 0, totalCents: rr.cents });
    }

    /* ── Top-heavy (§416) ── */
    var th = topHeavy(plan, lim, ps);

    /* ── Coverage (§410(b) ratio percentage) ── */
    var coverage = coverageTest(plan, ps);

    /* ── 402(g) / 415(c) exceptions ── */
    var exc402g = ps.filter(function (x) { return x.excess402gCents > 0; })
      .map(function (x) { return { id: x.id, hce: x.hce, excessCents: x.excess402gCents, totalCents: x.totalDeferralCents }; });
    var exc415 = ps.filter(function (x) { return x.excess415Cents > 0; })
      .map(function (x) { return { id: x.id, hce: x.hce, excessCents: x.excess415Cents, annualAdditionsCents: x.annualAdditionsCents, limitCents: x.limit415Cents }; });

    /* ── deadlines & §4979 excise ── */
    var deadlines = deadlineSet(plan.year, plan.eaca);
    var adpExcessCents = adp.pass ? 0 : adp.excess.totalExcess;
    var acpExcessCents = acp.pass ? 0 : acp.excess.totalExcess;
    var totalExcessCents = adpExcessCents + acpExcessCents;
    var effectiveDeadline = plan.eaca ? deadlines.eacaDeadline : deadlines.adpAcpDeadline;
    var corrDate = (plan.correctionDate || '').trim() || effectiveDeadline;
    var excise = { correctionDate: corrDate, effectiveDeadline: effectiveDeadline,
      afterDeadline: corrDate > effectiveDeadline, afterOuter: corrDate > deadlines.outerLimit,
      exciseCents: 0, adpExcessCents: adpExcessCents, acpExcessCents: acpExcessCents, totalExcessCents: totalExcessCents };
    if (corrDate > effectiveDeadline && totalExcessCents > 0) {
      excise.exciseCents = halfUpDiv(totalExcessCents, 10); // 10% (§4979)
    }

    /* ── fix options (fewest-cost comparison) ── */
    var fixes = fixOptions(plan, lim, nhce, hce, adp, acp, adpExcessCents, acpExcessCents);

    /* ── validation warnings ── */
    var warnings = validate(plan, lim, ps, employees);
    // §1.401(k)-2(a)(1)(i)(A) / §1.401(m)-2(a)(1)(i)(A): the 125% band limit is held to floor(1.25 × NHCE).
    // When 1.25 × NHCE lands exactly on half of 0.01%p (e.g. 8.02% → 10.025%) the two readings differ by
    // 1bp: the regulation examples show the product rounded to the nearest 0.01%p. Flag that boundary.
    function isLimitBoundary(nhceBp) { return nhceBp > 800 && (nhceBp * 5) % 4 === 2; }
    var boundary = [];
    if (isLimitBoundary(adp.nhceAdpBp)) boundary.push({ name: 'ADP', bp: adp.nhceAdpBp });
    if (acp.applicable && isLimitBoundary(acp.nhceAdpBp)) boundary.push({ name: 'ACP', bp: acp.nhceAdpBp });
    if (boundary.length) {
      var bMsg = boundary.map(function (b) {
        var exact = b.bp * 5 / 4, down = Math.floor(exact);
        return b.name + ': NHCE ' + (b.bp / 100).toFixed(2) + '% × 1.25 = ' + (exact / 100) + '%, so the limit is held to ' + (down / 100).toFixed(2) + '% (rounded to the nearest 0.01%p it would be ' + ((down + 1) / 100).toFixed(2) + '%)';
      }).join('. ');
      warnings.push({ level: 'warn', code: 'LIMIT_125_BOUNDARY', message: bMsg + '. This tool rounds the 125% limit down (the literal “not more than 1.25 × NHCE” reading); the regulation examples (§1.401(k)-2(a)(7)) show the product rounded to the nearest 0.01%p. If the HCE average falls between the two limits, confirm with your TPA.' });
    }
    if (!adp.pass && adp.excess) {
      var step2 = {};
      for (i = 0; i < adp.excess.refunds.length; i++) step2[adp.excess.refunds[i].id] = adp.excess.refunds[i].cents;
      var overlap = exc402g.filter(function (x) { return (step2[x.id] || 0) > 0; });
      if (overlap.length) warnings.push({ level: 'warn', code: 'EXCESS_402G_AND_ADP', message: overlap.length + ' HCE(s) have both a §402(g) excess deferral and an ADP refund (' + overlap.slice(0, 5).map(function (x) { return x.id; }).join(', ') + '). The ADP distribution is reduced by excess deferrals already distributed for the year (§1.401(k)-2(b)(4)(i)); the two amounts are NOT netted in this schedule — do not pay both in full.' });
    }

    return {
      version: VERSION, basisDate: BASIS_DATE, plan: plan, limits: lim,
      participants: ps,
      counts: { total: ps.length, eligible: testPop.length, hce: hce.length, nhce: nhce.length,
        key: ps.filter(function (x) { return x.key; }).length, excluded: ps.filter(function (x) { return x.excluded; }).length },
      adp: adp, acp: acp,
      recharacterization: { rows: rechar, totalCents: recharTotal },
      adpRefundsFinal: adpRefundsFinal,
      topHeavy: th, coverage: coverage,
      exc402g: exc402g, exc415: exc415,
      deadlines: deadlines, excise: excise,
      fixes: fixes, warnings: warnings
    };
  }

  /* ─────────────── ADP / ACP shared test routine ─────────────── */
  function runTest(name, plan, lim, nhce, hce, bpKey, numKey, priorNhceBp) {
    var nhceAdpBp, hceAdpBp, limitBp, pass, excess = null;
    var nhceBps = nhce.map(function (x) { return x[bpKey]; });
    var hceBps = hce.map(function (x) { return x[bpKey]; });
    hceAdpBp = avgBp(hceBps);
    if (priorNhceBp != null) nhceAdpBp = priorNhceBp;
    else nhceAdpBp = avgBp(nhceBps);
    limitBp = statLimitBp(nhceAdpBp);
    pass = hceAdpBp <= limitBp;
    if (hce.length === 0) { pass = true; hceAdpBp = 0; }
    // §1.401(k)-2(a)(1)(ii) / §1.401(m)-2(a)(1)(ii): no eligible NHCEs in the applicable year → the test is deemed satisfied
    var deemedPass = false;
    if (hce.length > 0 && priorNhceBp == null && nhce.length === 0) { pass = true; deemedPass = true; }

    var items = hce.map(function (x) {
      return { id: x.id, bp: x[bpKey], dollars: x[numKey], comp: x.testingCompCents };
    });
    var lv = leveling(items, limitBp);
    excess = lv;
    if (pass) { excess = { pass: true, totalExcessBpSum: 0, step1: lv.step1.map(function (s) { return { id: s.id, leveledBp: s.leveledBp, reductionCents: 0 }; }), totalExcess: 0, refunds: lv.refunds.map(function (r) { return { id: r.id, cents: 0 }; }) }; }
    return {
      name: name,
      applicable: true,
      hceCount: hce.length,
      nhceCount: nhce.length,
      hceAdpBp: hceAdpBp,
      nhceAdpBp: nhceAdpBp,
      nhceAdpBpCurrent: avgBp(nhceBps),
      limitBp: limitBp,
      pass: pass,
      deemedPass: deemedPass,
      headroomBp: limitBp - hceAdpBp,
      excess: excess
    };
  }

  /* ─────────────── Top-heavy (§416) ─────────────── */
  function topHeavy(plan, lim, ps) {
    var out = { exempt: false, isTopHeavy: false, basis: 'contrib', ratioPct: 0,
      keyTotalCents: 0, allTotalCents: 0, minPctBp: 0, minContributionCents: 0,
      alreadyProvidedCents: 0, shortfallCents: 0, rows: [] };
    if (plan.topHeavySafeHarbor) {
      out.exempt = true;
      out.note = 'Exempt under §416(g)(4)(H): a plan consisting solely of elective deferrals and safe harbor contributions.';
    }
    var hasBalance = ps.some(function (x) { return x.balanceCents != null && x.balanceCents > 0; });
    var basis = plan.topHeavyBasis === 'auto' ? (hasBalance ? 'balance' : 'contrib') : plan.topHeavyBasis;
    if (basis === 'balance' && !hasBalance) basis = 'contrib';
    out.basis = basis;

    function valueOf(p) {
      if (basis === 'balance') return p.balanceCents || 0;
      return p.preTaxCents + p.rothCents + p.catchUpCents + p.matchCents + p.nonelectiveCents + p.afterTaxCents;
    }
    var keyTotal = 0, allTotal = 0, i;
    for (i = 0; i < ps.length; i++) {
      var v = valueOf(ps[i]);
      allTotal += v;
      if (ps[i].key) keyTotal += v;
    }
    out.keyTotalCents = keyTotal;
    out.allTotalCents = allTotal;
    out.ratioPct = allTotal > 0 ? Math.round(keyTotal * 10000 / allTotal) / 100 : 0;
    out.isTopHeavy = !out.exempt && allTotal > 0 && keyTotal * 100 > allTotal * 60;

    // highest key-employee contribution rate (all contributions incl. deferrals) / comp
    var keyHighestBp = 0;
    for (i = 0; i < ps.length; i++) {
      var kp = ps[i];
      if (!kp.key || kp.testingCompCents <= 0) continue;
      var contributed = kp.preTaxCents + kp.rothCents + kp.catchUpCents + kp.matchCents + kp.nonelectiveCents + kp.afterTaxCents;
      var r = bpFromRatio(contributed, kp.testingCompCents);
      if (r > keyHighestBp) keyHighestBp = r;
    }
    if (out.isTopHeavy) {
      out.minPctBp = Math.min(300, keyHighestBp);
      for (i = 0; i < ps.length; i++) {
        var p = ps[i];
        if (p.key || !p.eligible || p.testingCompCents <= 0) continue;
        var required = halfUpDiv(p.testingCompCents * out.minPctBp, 10000);
        var provided = p.nonelectiveCents + p.matchCents;
        var shortfall = Math.max(0, required - provided);
        out.minContributionCents += required;
        out.alreadyProvidedCents += Math.min(required, provided);
        out.shortfallCents += shortfall;
        if (required > 0) out.rows.push({ id: p.id, compCents: p.testingCompCents, requiredCents: required, providedCents: provided, shortfallCents: shortfall });
      }
    }
    return out;
  }

  /* ─────────────── Coverage (§410(b) ratio percentage) ─────────────── */
  function coverageTest(plan, ps) {
    var nonExcludable = ps.filter(function (p) {
      if (p.excluded) return false;
      if (p.age != null && p.age < plan.minAge) return false;
      if (p.hours != null && plan.serviceHours > 0 && p.hours < plan.serviceHours) return false;
      if (p.hours === 0) return false;
      return true;
    });
    // §1.410(b)-3(a)(2)(i): under a §401(k)/(m) arrangement an employee benefits if eligible to defer, whether or not they do
    function benefiting(p) { return p.eligible; }
    var hAll = nonExcludable.filter(function (p) { return p.hce; });
    var nAll = nonExcludable.filter(function (p) { return !p.hce; });
    var hBen = hAll.filter(benefiting);
    var nBen = nAll.filter(benefiting);
    var hPct = hAll.length ? hBen.length / hAll.length : 0;
    var nPct = nAll.length ? nBen.length / nAll.length : 1;
    var ratioPct = hPct > 0 ? (nPct / hPct) * 100 : 100;
    return {
      hceTotal: hAll.length, hceBenefiting: hBen.length,
      nhceTotal: nAll.length, nhceBenefiting: nBen.length,
      hcePct: Math.round(hPct * 10000) / 100, nhcePct: Math.round(nPct * 10000) / 100,
      ratioPct: Math.round(ratioPct * 100) / 100,
      pass: ratioPct >= 70 - 1e-9,
      note: ratioPct >= 70 ? 'Ratio percentage test met (≥ 70%).' : 'Below 70% — the average benefit test (nondiscriminatory classification + average benefit percentage) must also be satisfied; not modeled here. Review with the plan’s TPA.'
    };
  }

  /* ─────────────── Deadlines ─────────────── */
  function deadlineSet(year, eaca) {
    return {
      yearEnd: year + '-12-31',
      adpAcpDeadline: (year + 1) + '-03-15',     // 2½ months after a calendar plan year end
      eacaDeadline: (year + 1) + '-06-30',       // 6 months — EACA automatic-contribution plans
      outerLimit: (year + 1) + '-12-31',         // 12-month outer limit (EPCRS after)
      deferral402gDeadline: (year + 1) + '-04-15',
      form5330Due: (year + 2) + '-03-31',        // last day of the 15th month after plan year end
      eaca: !!eaca
    };
  }

  /* ─────────────── Fix options (M13) ─────────────── */
  function fixOptions(plan, lim, nhce, hce, adp, acp, adpExcessCents, acpExcessCents) {
    var out = {
      refund: { employerCostCents: 0, hceRefundCents: adpExcessCents + acpExcessCents, adpCents: adpExcessCents, acpCents: acpExcessCents },
      uniformQnec: { feasible: false, qnecBp: 0, costCents: 0, allocations: [] },
      bottomUpQnec: { feasible: false, costCents: 0, allocations: [], capBp: 500 },
      shNonelective3: { costCents: 0, pctBp: 300 },
      shBasicMatch: { costCents: 0 }
    };
    var i;
    // Safe harbor costs (next-year design alternative; employer cost estimate)
    var elig = nhce.concat(hce);
    var compAll = 0;
    for (i = 0; i < elig.length; i++) compAll += elig[i].testingCompCents;
    out.shNonelective3.costCents = halfUpDiv(compAll * 300, 10000);
    var matchCost = 0;
    for (i = 0; i < elig.length; i++) {
      var p = elig[i];
      var rateBp = p.testingCompCents > 0 ? bpFromRatio(p.adpNumeratorCents, p.testingCompCents) : 0;
      var m = Math.min(rateBp, 300) * 10000 + (rateBp > 300 ? Math.floor(Math.min(rateBp - 300, 200) * 5000) : 0); // 100% of first 3% + 50% of next 2%
      matchCost += halfUpDiv(p.testingCompCents * m, 100000000);
    }
    out.shBasicMatch.costCents = matchCost;

    if (adp.pass || !hce.length) { out.uniformQnec.note = 'ADP test already passes.'; out.bottomUpQnec.note = 'ADP test already passes.'; return out; }

    var hceAdpBp = adp.hceAdpBp;
    var targetNhceBp = requiredNhceBp(hceAdpBp);
    out.targetNhceBp = targetNhceBp;
    if (plan.nhceMethod === 'prior') {
      // the limit comes from last year's NHCE ADP: a QNEC to this year's NHCEs cannot move it
      var priorNote = 'Not available under prior-year testing: the limit is set by last year’s NHCE ADP, which a QNEC to this year’s NHCEs does not change (a QNEC for the prior year had to be contributed by the end of the year being tested).';
      out.uniformQnec.note = priorNote;
      out.bottomUpQnec.note = priorNote;
      return out;
    }

    // Uniform QNEC: same % of compensation to every eligible NHCE, counted up to 5% of comp.
    function nhceAdpWith(extraByIndex) {
      var s = 0;
      for (var k = 0; k < nhce.length; k++) {
        var p = nhce[k];
        var q = Math.min(500, extraByIndex[k] || 0); // 5% cap on QNEC counted in ADP
        var add = halfUpDiv(p.testingCompCents * q, 10000);
        s += bpFromRatio(p.adpNumeratorCents + add, p.testingCompCents);
      }
      return avgBpN(s, nhce.length);
    }
    function avgBpN(sum, n) { return n ? halfUpDiv(sum, n) : 0; }

    var q = 0, found = false;
    for (q = 0; q <= 500; q++) {
      var arr = [];
      for (i = 0; i < nhce.length; i++) arr.push(q);
      var nb = nhceAdpWith(arr);
      if (statLimitBp(nb) >= hceAdpBp) { found = true; break; }
    }
    if (found) {
      var uni = [], cost = 0;
      for (i = 0; i < nhce.length; i++) {
        var amt = halfUpDiv(nhce[i].testingCompCents * q, 10000);
        cost += amt;
        if (amt > 0) uni.push({ id: nhce[i].id, qnecCents: amt, qnecBp: q });
      }
      out.uniformQnec = { feasible: true, qnecBp: q, costCents: cost, allocations: uni };
    } else {
      out.uniformQnec = { feasible: false, qnecBp: 0, costCents: 0, allocations: [],
        note: 'A uniform QNEC of 5% of compensation to every NHCE is not enough; the 5% cap on QNECs that may be counted in the ADP test prevents a larger uniform fix.' };
    }

    // Bottom-up QNEC: lowest-paid NHCE first, up to 5% of compensation per person.
    var order = nhce.slice().sort(function (a, b) { return a.testingCompCents - b.testingCompCents || (a.id < b.id ? -1 : 1); });
    var allocBp = order.map(function () { return 0; });
    var buDone = false, buTotal = 0;
    // running sum of the NHCE ratios: only the participant being stepped changes, so the search is O(n x 500)
    // instead of O(n² x 500) — same result, no browser freeze on a census of a few hundred NHCEs
    var curBp = order.map(function (pm) { return bpFromRatio(pm.adpNumeratorCents, pm.testingCompCents); });
    var sumBp = 0, k2;
    for (k2 = 0; k2 < curBp.length; k2++) sumBp += curBp[k2];
    outer:
    for (var idx = 0; idx < order.length; idx++) {
      var pm = order[idx];
      for (var step = 1; step <= 500; step++) {
        allocBp[idx] = step;
        var addC = halfUpDiv(pm.testingCompCents * step, 10000);
        var newBp = bpFromRatio(pm.adpNumeratorCents + addC, pm.testingCompCents);
        sumBp += newBp - curBp[idx];
        curBp[idx] = newBp;
        var nb2 = avgBpN(sumBp, order.length);
        if (statLimitBp(nb2) >= hceAdpBp) { buDone = true; break outer; }
      }
    }
    if (buDone) {
      var buAlloc = [];
      for (i = 0; i < order.length; i++) {
        if (allocBp[i] > 0) {
          var amt2 = halfUpDiv(order[i].testingCompCents * allocBp[i], 10000);
          buTotal += amt2;
          buAlloc.push({ id: order[i].id, qnecCents: amt2, qnecBp: allocBp[i] });
        }
      }
      out.bottomUpQnec = { feasible: true, costCents: buTotal, allocations: buAlloc, capBp: 500 };
    } else {
      out.bottomUpQnec = { feasible: false, costCents: 0, allocations: [], capBp: 500,
        note: 'Even a bottom-up QNEC at the 5% per-person cap does not lift the NHCE ADP enough (the plan’s representative contribution rate would have to be tested for a larger QNEC).' };
    }

    // recommended employer-cost option among the contribution fixes that cure THIS year's failure
    // (the safe harbor rows are next-year designs and are never offered as the "fix")
    var cands = [];
    if (out.bottomUpQnec.feasible) cands.push({ key: 'bottomUpQnec', cost: out.bottomUpQnec.costCents });
    if (out.uniformQnec.feasible) cands.push({ key: 'uniformQnec', cost: out.uniformQnec.costCents });
    cands.sort(function (a, b) { return a.cost - b.cost; });
    out.cheapestContributionFix = cands.length ? cands[0].key : '';
    out.targetNhceBp = targetNhceBp;
    return out;
  }

  /* ─────────────── Validation warnings (M14) ─────────────── */
  function validate(plan, lim, ps, employees) {
    var w = [];
    function add(level, code, msg) { w.push({ level: level, code: code, message: msg }); }
    var i, seen = {}, dups = [];
    for (i = 0; i < ps.length; i++) {
      if (seen[ps[i].id]) dups.push(ps[i].id); else seen[ps[i].id] = 1;
    }
    if (dups.length) add('error', 'DUPLICATE_ID', 'Duplicate Employee ID(s): ' + dups.slice(0, 5).join(', ') + (dups.length > 5 ? ' …' : '') + ' — each row is tested separately; merge them before filing.');
    if (!ps.length) { add('error', 'NO_DATA', 'No employees found. Load a census CSV/XLSX or the sample company.'); return w; }

    var noComp = ps.filter(function (p) { return p.eligible && p.testingCompCents <= 0; });
    if (noComp.length) add('warn', 'NO_COMP', noComp.length + ' eligible participant(s) have $0 or blank compensation and are left out of the ratio tests: ' + noComp.slice(0, 4).map(function (p) { return p.id; }).join(', '));
    var over = ps.filter(function (p) { return p.totalDeferralCents > p.compCents && p.compCents > 0; });
    if (over.length) add('warn', 'DEFERRAL_GT_COMP', over.length + ' participant(s) deferred more than their compensation (' + over.slice(0, 4).map(function (p) { return p.id; }).join(', ') + '). Check the census.');
    var neg = employees.filter(function (e) { return e.negatives; });
    if (neg.length) add('warn', 'NEGATIVE', neg.length + ' row(s) contained negative or unreadable amounts; negatives were kept as entered.');
    var noAge = ps.filter(function (p) { return p.age == null; });
    if (noAge.length) add('warn', 'NO_AGE', noAge.length + ' participant(s) have no age or usable DOB — catch-up eligibility and the age-21 test cannot be checked for them.');
    var noPrior = ps.filter(function (p) { return p.priorCompCents == null; });
    if (noPrior.length) add('info', 'NO_PRIOR_COMP', noPrior.length + ' participant(s) have no prior-year compensation ("' + (plan.year - 1) + ' Compensation" column). The HCE compensation test uses current-year compensation for them; add the lookback column for a definitive HCE list.');
    var noHours = ps.filter(function (p) { return p.hours == null; });
    if (noHours.length) add('info', 'NO_HOURS', noHours.length + ' participant(s) have no Hours of Service; the service requirement (' + plan.serviceHours + ' hours) was not applied to them.');
    var ownMissing = ps.every(function (p) { return !(p.ownershipPct > 0); });
    if (ownMissing) add('warn', 'NO_OWNERSHIP', 'No ownership percentages found — 5% owners (HCE) and owners (key employees) may be missing. Map an "Ownership %" column if your census has one.');
    var noneHce = ps.filter(function (p) { return p.eligible && p.hce; }).length === 0;
    if (noneHce) add('info', 'NO_HCE', 'No HCEs in the test population — the ADP/ACP tests pass automatically.');
    var capped = ps.filter(function (p) { return p.compCapped; });
    if (capped.length) add('info', 'COMP_CAP', capped.length + ' participant(s) earn above the §401(a)(17) cap: testing compensation is capped at $' + lim.compCap.toLocaleString('en-US') + ' (' + plan.year + ').');
    if (plan.nhceMethod === 'prior') add('info', 'PRIOR_METHOD', 'Prior-year testing uses the prior-year NHCE ADP/ACP percentages you entered (' + plan.priorNhceAdpPct + '% / ' + plan.priorNhceAcpPct + '%); the current-year NHCE averages are shown for reference only.');
    if (plan.year === 2026) add('info', 'LIMITS_2026', 'Statutory limits: IRS Notice 2025-67 (2026). The 2027 limits (IRS Notice 2026-66) are published but are not built into this version.');
    else add('info', 'LIMITS_2025', 'Statutory limits: IRS Notice 2024-80 (2025).');
    var unpaidCatch = ps.filter(function (p) { return p.catchUpCents > 0 && p.catchUpLimitCents === 0; });
    if (unpaidCatch.length) add('warn', 'CATCHUP_NOT_ELIGIBLE', unpaidCatch.length + ' participant(s) show catch-up deferrals but are not catch-up eligible (under 50, or catch-up is turned off in Plan setup). Those dollars count in the ADP test.');
    var cuOver = ps.filter(function (p) { return p.catchUpCents > p.catchUpLimitCents && p.catchUpLimitCents > 0; });
    if (cuOver.length) add('warn', 'CATCHUP_OVER_LIMIT', cuOver.length + ' participant(s) show catch-up deferrals above the ' + plan.year + ' catch-up limit; the excess is treated as a §402(g) excess deferral.');

    function idList(list) { return list.slice(0, 5).map(function (p) { return p.id; }).join(', ') + (list.length > 5 ? ' …' : ''); }
    var cuLow = ps.filter(function (p) { return p.effectiveCatchUpCents > Math.max(0, p.totalDeferralCents - lim.deferral * 100); });
    if (cuLow.length) add('warn', 'CATCHUP_BELOW_402G', cuLow.length + ' participant(s) have catch-up dollars left out of the ADP test although their total deferrals are not over the §402(g) limit by that amount (' + idList(cuLow) + '). A deferral is a catch-up contribution only where it exceeds a statutory, plan-imposed or ADP limit (§1.414(v)-1(b)); unless the plan has its own deferral cap, move those dollars to the regular deferral column.');
    var paidIn = ps.filter(function (p) { return !p.eligible && !p.excluded && p.eligibleOverride !== 'N' && (p.adpNumeratorCents > 0 || p.matchCents > 0 || p.afterTaxCents > 0); });
    if (paidIn.length) add('warn', 'CONTRIBUTED_BUT_INELIGIBLE', paidIn.length + ' employee(s) deferred or received a match this year but are treated as not eligible (' + idList(paidIn) + '). Anyone who was able to defer was an eligible employee: they belong in the ADP/ACP test — set Eligible = Y, or check the age / service settings.');
    var hoursOut = ps.filter(function (p) {
      return !p.eligible && !p.excluded && !p.eligibleOverride && plan.serviceHours > 0 && p.hours != null && p.hours > 0 &&
        p.hours < plan.serviceHours && !(p.age != null && p.age < plan.minAge) && paidIn.indexOf(p) < 0;
    });
    if (hoursOut.length) add('warn', 'HOURS_EXCLUDED', hoursOut.length + ' employee(s) are treated as not eligible only because this year’s hours are below the service requirement (' + idList(hoursOut) + '). Someone who entered the plan in an earlier year stays an eligible employee whatever this year’s hours — set Eligible = Y for them, or they are missing from the ADP/ACP averages and the top-heavy minimum.');
    var forced = ps.filter(function (p) { return p.hceForcedEligible; });
    if (forced.length) add('warn', 'HCE_FORCED_ELIGIBLE', forced.length + ' HCE(s) are counted in the tests although they do not meet the age / service settings (' + idList(forced) + '). If they have not entered the plan they are not eligible employees and their ratios pull the HCE average down — set Eligible = N for them.');
    var hceOverrideN = ps.filter(function (p) { return p.hce && p.eligibleOverride === 'N'; });
    if (hceOverrideN.length) add('warn', 'HCE_EXCLUDED_BY_OVERRIDE', hceOverrideN.length + ' HCE(s) are marked Eligible = N on the census (' + idList(hceOverrideN) + ') and are left out of the ADP/ACP test. An HCE who is otherwise excludable only by age or service stays in the test (§410(b)(4)(B)) unless the census overrides it — an explicit Eligible = N is respected. Check the census before filing.');
    if (plan.excludedClasses) {
      var terms = String(plan.excludedClasses).split(/[,;|]/).map(function (t) { return t.trim().toLowerCase(); }).filter(function (t) { return !!t; });
      var hit = {}, loose = [], cls;
      for (i = 0; i < ps.length; i++) if (ps[i].excluded) hit[ps[i].classification] = (hit[ps[i].classification] || 0) + 1;
      for (cls in hit) if (terms.indexOf(cls.trim().toLowerCase()) < 0) loose.push('"' + cls + '" (' + hit[cls] + ')');
      if (loose.length) add('warn', 'EXCLUDED_CLASS_PARTIAL', 'Excluded classifications are matched as substrings; these values were excluded without being an exact match: ' + loose.slice(0, 6).join(', ') + '. Check that, for example, "Non-Union" was not swept up by "Union".');
    }
    var ownMax = 0;
    for (i = 0; i < employees.length; i++) ownMax = Math.max(ownMax, Number(employees[i].ownershipPct) || 0);
    if (ownMax > 0 && ownMax <= 1) add('warn', 'OWNERSHIP_FRACTION', 'Every ownership value is 1 or less (largest: ' + ownMax + '). A percent-formatted Excel column arrives as a fraction (0.6 = 60%), and the tests read 0.6 as 0.6%, so 5% owners and key employees are missed. Enter percent points (60) if these are fractions.');
    var unread = [];
    for (i = 0; i < employees.length; i++) if (employees[i].unreadable && employees[i].unreadable.length) unread.push(employees[i].id + ' [' + employees[i].unreadable.join(', ') + ']');
    if (unread.length) add('warn', 'UNREADABLE_AMOUNT', unread.length + ' row(s) have amount cells that are not blank but could not be read as numbers and were treated as blank / $0: ' + unread.slice(0, 5).join('; ') + (unread.length > 5 ? ' …' : '') + '. Fix the cells (digits only) and reload.');
    var newHires = ps.filter(function (p) { return p.newHireNoLookback; });
    if (newHires.length) add('info', 'NEW_HIRE_NO_LOOKBACK', newHires.length + ' employee(s) were hired in ' + plan.year + ' and have no prior-year compensation (' + idList(newHires) + '): they are not HCEs by compensation for ' + plan.year + ' (5% owners still are).');
    var nNhce = ps.filter(function (p) { return p.eligible && !p.hce && p.testingCompCents > 0; }).length;
    var nHce = ps.filter(function (p) { return p.eligible && p.hce && p.testingCompCents > 0; }).length;
    if (nHce > 0 && nNhce === 0 && plan.nhceMethod !== 'prior') add('warn', 'NO_NHCE', 'No eligible NHCEs in the test population — the ADP and ACP tests are deemed satisfied (§1.401(k)-2(a)(1)(ii), §1.401(m)-2(a)(1)(ii)). Check the census if you expected NHCEs.');
    return w;
  }

  return {
    VERSION: VERSION,
    BASIS_DATE: BASIS_DATE,
    LIMITS: LIMITS,
    DEFAULT_PLAN: DEFAULT_PLAN,
    bpFromRatio: bpFromRatio,
    avgBp: avgBp,
    pctToBp: pctToBp,
    bpToPct: bpToPct,
    statLimitBp: statLimitBp,
    requiredNhceBp: requiredNhceBp,
    leveling: leveling,
    classify: classify,
    normalizePlan: normalizePlan,
    computeAll: computeAll,
    deadlineSet: deadlineSet
  };
});
