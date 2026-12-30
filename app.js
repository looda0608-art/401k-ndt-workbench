/* 401(k) Nondiscrimination Testing Workbench — UI (browser-local). */
(function () {
  'use strict';
  var D = document;
  var NDT = window.LoodaNDT;
  var CENSUS = window.LoodaCensus;

  /* ───────────── tiny DOM helpers (textContent only — no innerHTML with data) ───────────── */
  function $(id) { return D.getElementById(id); }
  function h(tag, attrs) {
    var e = D.createElement(tag);
    if (attrs) {
      for (var k in attrs) {
        if (k === 'class') e.className = attrs[k];
        else if (k === 'text') e.textContent = attrs[k];
        else if (k === 'html') e.innerHTML = attrs[k]; // static strings only — never data
        else if (k.indexOf('on') === 0 && typeof attrs[k] === 'function') e.addEventListener(k.slice(2), attrs[k]);
        else e.setAttribute(k, attrs[k]);
      }
    }
    for (var i = 2; i < arguments.length; i++) add(e, arguments[i]);
    return e;
  }
  function add(parent, kid) {
    if (kid == null) return;
    if (Array.isArray(kid)) { kid.forEach(function (k) { add(parent, k); }); return; }
    if (typeof kid === 'string' || typeof kid === 'number') parent.appendChild(D.createTextNode(String(kid)));
    else parent.appendChild(kid);
  }
  function clear(node) { while (node && node.firstChild) node.removeChild(node.firstChild); }

  function money(cents) {
    if (cents == null || isNaN(cents)) return '—';
    var neg = cents < 0;
    var s = (Math.abs(cents) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return (neg ? '−$' : '$') + s;
  }
  function pct(bp) { return (bp / 100).toFixed(2) + '%'; }
  function num(n) { return (Number(n) || 0).toLocaleString('en-US'); }

  /* ───────────── state ───────────── */
  var state = {
    plan: Object.assign({}, NDT.DEFAULT_PLAN),
    table: null, mapping: {}, employees: [], result: null,
    sourceName: '', loadedYear: null, isSample: false
  };
  var SAMPLE_SOURCE = 'Sample Company (25 employees)';

  /* ───────────── plan form ───────────── */
  var PLAN_FIELDS = [
    ['planYear', 'year', 'int'], ['nhceMethod', 'nhceMethod', 'str'], ['priorNhceAdp', 'priorNhceAdpPct', 'num'],
    ['priorNhceAcp', 'priorNhceAcpPct', 'num'], ['minAge', 'minAge', 'int'], ['serviceHours', 'serviceHours', 'int'],
    ['excludedClasses', 'excludedClasses', 'str'], ['correctionDate', 'correctionDate', 'str'], ['thBasis', 'topHeavyBasis', 'str'],
    ['capComp', 'capComp', 'bool'], ['topPaid', 'topPaidElection', 'bool'], ['catchUpAllowed', 'catchUpAllowed', 'bool'],
    ['autoCatchUp', 'autoCatchUp', 'bool'], ['eaca', 'eaca', 'bool'], ['qnecInAdp', 'qnecInAdp', 'bool'], ['thSafeHarbor', 'topHeavySafeHarbor', 'bool']
  ];

  function syncFormFromPlan(skipEl) {
    PLAN_FIELDS.forEach(function (f) {
      var el = $(f[0]); if (!el) return;
      var v = state.plan[f[1]];
      if (f[2] === 'bool') el.checked = !!v;
      // never rewrite the field being typed in: re-assigning .value drops a trailing "." and moves the caret ("4.47" became "474")
      else if (el !== skipEl) el.value = v == null ? '' : v;
    });
    var prior = state.plan.nhceMethod === 'prior';
    $('priorNhceAdp').disabled = !prior;
    $('priorNhceAcp').disabled = !prior;
    D.querySelectorAll('#priorAdpWrap label, #priorAcpWrap label').forEach(function (l) { l.style.opacity = prior ? '1' : '.45'; });
    var lim = NDT.LIMITS[state.plan.year];
    $('limitsInline').textContent = 'Active limits (' + lim.year + ', ' + lim.source + '): §402(g) $' + num(lim.deferral) +
      ' · catch-up $' + num(lim.catchUp) + ' (60–63 $' + num(lim.catchUp6063) + ') · §415(c) $' + num(lim.dc415) +
      ' · §401(a)(17) $' + num(lim.compCap) + ' · HCE $' + num(lim.hce) + ' (prior-year pay) · key officer $' + num(lim.keyOfficer) +
      ' · SS wage base $' + num(lim.ssWageBase) + '.';
  }

  function readPlanFromForm(ev) {
    var prevYear = Number(state.plan.year);
    PLAN_FIELDS.forEach(function (f) {
      var el = $(f[0]); if (!el) return;
      if (f[2] === 'bool') state.plan[f[1]] = el.checked;
      else if (f[2] === 'int') state.plan[f[1]] = Math.max(0, parseInt(el.value, 10) || 0);
      else if (f[2] === 'num') state.plan[f[1]] = Math.max(0, parseFloat(el.value) || 0);
      else state.plan[f[1]] = el.value;
    });
    if (!NDT.LIMITS[state.plan.year]) state.plan.year = 2026;
    state.plan.year = Number(state.plan.year);
    // while a text / number field is being edited ('input'), leave its raw text alone; it is normalised on 'change' (blur)
    syncFormFromPlan(ev && ev.type === 'input' ? ev.target : null);
    if (state.plan.year !== prevYear) rebuildEmployees();
    run();
  }

  /* ───────────── tabs ───────────── */
  var TABS = ['census', 'plan', 'results', 'refunds', 'fixes', 'reports'];
  var currentTab = 'census';
  function setTab(name, focus) {
    currentTab = name;
    TABS.forEach(function (t) {
      var btn = $('tab-' + t), panel = $('panel-' + t);
      var on = t === name;
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
      btn.tabIndex = on ? 0 : -1;
      panel.hidden = !on;
      if (on && focus && btn.focus) btn.focus();
    });
  }
  function wireTabs() {
    TABS.forEach(function (t) {
      var btn = $('tab-' + t);
      btn.addEventListener('click', function () { setTab(t); });
      btn.addEventListener('keydown', function (e) {
        var i = TABS.indexOf(t);
        if (e.key === 'ArrowRight') { e.preventDefault(); setTab(TABS[(i + 1) % TABS.length], true); }
        if (e.key === 'ArrowLeft') { e.preventDefault(); setTab(TABS[(i + TABS.length - 1) % TABS.length], true); }
      });
    });
  }

  /* ───────────── census loading ───────────── */
  function rebuildEmployees() {
    if (!state.table) { state.employees = []; return; }
    var yr = Number(state.plan.year);
    var emps = CENSUS.buildEmployees(state.table, state.mapping, yr);
    var base = state.loadedYear || yr;
    var diff = yr - base;
    if (diff !== 0) emps.forEach(function (e) { if (e.age != null) e.age += diff; });
    state.employees = emps;
  }

  function loadTable(table, sourceName) {
    state.table = table;
    state.mapping = Object.assign({}, table.mapping);
    state.sourceName = sourceName || 'census';
    state.isSample = state.sourceName === SAMPLE_SOURCE;
    state.loadedYear = Number(state.plan.year);
    rebuildEmployees();
    buildMappingUI();
    run();
    renderCensusMeta();
  }

  function renderCensusMeta() {
    var t = state.table;
    if (!t) return;
    var n = t.rows.length;
    var dropLabels = t.sensitive.map(function (s) { return s.header + ' (' + (s.kind === 'ssn' ? 'SSN' : 'name') + ')'; });
    if (t.dobUsed) dropLabels.push(t.dobUsed + ' (DOB → age, then discarded)');
    var st = $('censusStatus');
    clear(st);
    add(st, [h('strong', { text: n + ' employees loaded' }), ' from ', h('strong', { text: state.sourceName }), ' · parsed in this browser tab — nothing was uploaded.' + (t.notes && t.notes.length ? ' ' + t.notes.join('; ') + '.' : '')]);
    var pn = $('privacyNote');
    pn.textContent = dropLabels.length
      ? 'Discarded on load, never stored: ' + dropLabels.join(' · ') + '. Participant rows are keyed by Employee ID only.'
      : 'No SSN, name or DOB column was found in this file — nothing to discard.';
    $('mapDetails').hidden = false;
    $('loadSummary').textContent = t.headers.length + ' fields kept · ' + t.rows.length + ' rows · ' + t.sensitive.length + ' sensitive column(s) discarded';
  }

  function buildMappingUI() {
    var t = state.table, grid = $('mapGrid');
    clear(grid);
    if (!t) return;
    CENSUS.FIELD_DEFS.forEach(function (f) {
      var sel = h('select', { 'data-field': f.key });
      sel.appendChild(h('option', { value: '-1', text: '— not mapped —' }));
      t.headers.forEach(function (hd, i) {
        sel.appendChild(h('option', { value: String(i), text: (i + 1) + '. ' + hd }));
      });
      sel.value = state.mapping[f.key] != null ? String(state.mapping[f.key]) : '-1';
      sel.addEventListener('change', function () {
        var v = parseInt(sel.value, 10);
        if (v >= 0) state.mapping[f.key] = v; else delete state.mapping[f.key];
        rebuildEmployees();
        run();
      });
      grid.appendChild(h('div', { class: 'mf' }, h('label', { text: f.label }), sel));
    });
  }

  function handleFiles(list) {
    if (!list || !list.length) return;
    if (list.length > 1) {
      alertMsg(list.length + ' files were selected — nothing was loaded and the census on screen is unchanged. Load one census file at a time (combine the files into one sheet first).');
      return;
    }
    handleFile(list[0]);
  }
  function handleFile(file) {
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var tables = CENSUS.tablesFromBuffer(reader.result, file.name, { planYear: Number(state.plan.year) });
        if (!tables.length) { alertMsg('No data rows were found in ' + file.name + '.'); return; }
        // a workbook is not one census: load the sheet that maps the most census fields and say what was left out,
        // instead of silently appending every other sheet (summaries, prior years) as extra employees
        var picked = tables[0];
        if (tables.length > 1) {
          var score = function (t) { return Object.keys(t.mapping || {}).length * 1000000 + t.rows.length; };
          tables.forEach(function (t) { if (score(t) > score(picked)) picked = t; });
          var left = tables.filter(function (t) { return t !== picked; }).map(function (t) { return '"' + (t.sheetName || 'unnamed') + '" (' + t.rows.length + ' rows)'; });
          picked.notes = (picked.notes || []).concat(['sheet "' + (picked.sheetName || 'unnamed') + '" was loaded; NOT loaded: ' + left.join(', ') + ' — put the whole census on one sheet']);
        }
        loadTable(picked, file.name);
        setTab('census');
      } catch (err) {
        alertMsg('Could not read ' + file.name + ': ' + err.message);
      }
    };
    reader.onerror = function () { alertMsg('Could not read the file.'); };
    reader.readAsArrayBuffer(file);
  }
  function alertMsg(msg) {
    var st = $('censusStatus');
    clear(st);
    add(st, h('span', { class: 'warn', text: msg }));
  }

  function loadSample() {
    var csv = window.LOODA_NDT_SAMPLE_CSV || '';
    var parsed = CENSUS.parseDelimited(csv);
    var table = CENSUS.prepareTable(parsed.rows, { planYear: 2026 });
    state.plan = Object.assign({}, NDT.DEFAULT_PLAN, { year: 2026, excludedClasses: 'Union' });
    syncFormFromPlan();
    state.loadedYear = 2026;
    loadTable(table, SAMPLE_SOURCE);
    setTab('census');
  }

  /* ───────────── run + render ───────────── */
  function run() {
    if (!state.employees.length) {
      state.result = null;
      renderEmpty();
      return;
    }
    state.result = NDT.computeAll(state.plan, state.employees);
    renderAll();
  }

  function renderEmpty() {
    clear($('summaryTiles')); clear($('adpBody')); clear($('acpBody')); clear($('thBody')); clear($('covBody')); clear($('limitsBody'));
    clear($('refundHead')); clear($('adpLvWrap')); clear($('acpLvWrap')); clear($('recharWrap')); clear($('deadlineWrap'));
    clear($('fixBody')); clear($('fixBottomUp')); clear($('fixUniform')); clear($('censusTable')); clear($('warnBox')); clear($('warnBoxResults'));
    clear($('noticeSelect')); clear($('noticePreview')); clear($('reportSummary'));
    $('countsLine').textContent = '';
    var sb = $('stickyBar'); sb.hidden = true;
    var ks = $('keySummary'); if (ks) { clear(ks); ks.hidden = true; }
    renderExampleBanner();
  }

  function renderAll() {
    var r = state.result;
    renderWarnings(r);
    renderCensusTable(r);
    renderResults(r);
    renderRefunds(r);
    renderFixes(r);
    renderReports(r);
    renderSticky(r);
    renderExampleBanner();
    renderKeySummary(r);
  }

  /* ── UI-only extras (2026-12-30): example-data banner and 3-card key results. No engine maths here. ── */
  function renderExampleBanner() {
    var b = $('exampleBanner'); if (!b) return;
    b.hidden = !state.isSample;
  }
  function keySummaryData(r) {
    var adp = r.adp, acp = r.acp, th = r.topHeavy, cov = r.coverage;
    var fails = [];
    if (!adp.pass) fails.push('ADP');
    if (acp.applicable && !acp.pass) fails.push('ACP');
    if (!th.exempt && th.isTopHeavy) fails.push('Top-heavy');
    if (!cov.pass) fails.push('§410(b) coverage');
    if (r.exc402g && r.exc402g.length) fails.push('§402(g) excess');
    if (r.exc415 && r.exc415.length) fails.push('§415(c) excess');
    var adpExcess = adp.pass ? 0 : adp.excess.totalExcess;
    var acpExcess = (acp.applicable && !acp.pass) ? acp.excess.totalExcess : 0;
    var rechar = r.recharacterization.totalCents;
    var qnec = null, qnecName = '';
    if (!adp.pass) {
      var bu = r.fixes.bottomUpQnec, un = r.fixes.uniformQnec;
      if (bu.feasible && (qnec == null || bu.costCents < qnec)) { qnec = bu.costCents; qnecName = 'Bottom-up QNEC · ' + bu.allocations.length + ' NHCEs'; }
      if (un.feasible && (qnec == null || un.costCents < qnec)) { qnec = un.costCents; qnecName = 'Uniform QNEC · ' + un.allocations.length + ' NHCEs'; }
    }
    return { pass: fails.length === 0, fails: fails, cash: adpExcess - rechar + acpExcess, acpExcess: acpExcess, rechar: rechar,
      qnec: qnec, qnecName: qnecName, adpPass: adp.pass };
  }
  function renderKeySummary(r) {
    var box = $('keySummary'); if (!box) return;
    clear(box);
    var d = keySummaryData(r);
    box.hidden = false;
    var sub1 = d.pass ? 'ADP · ACP · top-heavy · §410(b) · §402(g)/§415(c) all clear' : 'Failing: ' + d.fails.join(' · ');
    box.appendChild(h('div', { class: 'ks ' + (d.pass ? 'pass' : 'fail') },
      h('div', { class: 'k', text: 'Test result' }), h('div', { class: 'v', text: d.pass ? 'PASS' : 'FAIL' }), h('div', { class: 's', text: sub1 })));
    var sub2 = d.cash > 0
      ? 'Cash distributions' + (d.rechar > 0 ? ' · ' + money(d.rechar) + ' recharacterized as catch-up' : '') + (d.acpExcess > 0 ? ' · ACP ' + money(d.acpExcess) : '')
      : (d.rechar > 0 ? 'Excess recharacterized as catch-up — no cash refund' : 'No excess contributions to refund');
    box.appendChild(h('div', { class: 'ks ' + (d.cash > 0 ? 'fail' : 'na') },
      h('div', { class: 'k', text: 'Total refunds' }), h('div', { class: 'v', text: money(d.cash) }), h('div', { class: 's', text: sub2 })));
    var v3, s3, c3;
    if (d.adpPass) { v3 = '—'; s3 = 'Not needed — ADP test passes'; c3 = 'na'; }
    else if (d.qnec == null) { v3 = '—'; s3 = 'No QNEC option cures this year’s failure'; c3 = 'na'; }
    else { v3 = money(d.qnec); s3 = 'Lowest-cost QNEC — ' + d.qnecName; c3 = 'pass'; }
    box.appendChild(h('div', { class: 'ks ' + c3 },
      h('div', { class: 'k', text: 'Lowest QNEC' }), h('div', { class: 'v', text: v3 }), h('div', { class: 's', text: s3 })));
  }

  /* ── warnings ── */
  function renderWarnings(r) {
    var box = $('warnBox'); clear(box);
    var box2 = $('warnBoxResults'); clear(box2); // errors + warnings repeated on the Results tab; info lines stay on the Census tab
    (r.warnings || []).forEach(function (w) {
      var cls = w.level === 'error' ? 'warn err' : w.level === 'warn' ? 'warn warnlvl' : 'warn info';
      var txt = (w.level === 'error' ? '✕ ' : w.level === 'warn' ? '! ' : 'i ') + w.message;
      if (box) box.appendChild(h('div', { class: cls, text: txt }));
      if (box2 && w.level !== 'info') box2.appendChild(h('div', { class: cls, text: txt }));
    });
  }

  /* ── census table ── */
  function renderCensusTable(r) {
    var wrap = $('censusTable'); clear(wrap);
    if (!r) return;
    var t = h('table', { class: 'tbl' });
    var thead = h('thead', null, h('tr', null,
      h('th', { text: 'Employee ID' }), h('th', { text: 'Age' }), h('th', { text: 'Class' }), h('th', { text: 'Eligible' }),
      h('th', { text: 'HCE' }), h('th', { text: 'Key' }), h('th', { text: 'Testing comp' }),
      h('th', { text: 'Deferral (ADR)' }), h('th', { text: 'Match + after-tax (ACR)' }), h('th', { text: 'Flags' })));
    t.appendChild(thead);
    var tb = h('tbody');
    r.participants.forEach(function (p) {
      var flags = [];
      if (p.effectiveCatchUpCents > 0) flags.push('Catch-up ' + money(p.effectiveCatchUpCents));
      if (p.excess402gCents > 0) flags.push('402(g) excess ' + money(p.excess402gCents));
      if (p.excess415Cents > 0) flags.push('415(c) excess ' + money(p.excess415Cents));
      if (p.compCapped) flags.push('comp capped');
      if (p.rothCatchUpRequired) flags.push('Roth catch-up');
      var tr = h('tr', { class: (p.eligible ? '' : 'zero') },
        h('td', null, h('span', { class: 'strong', text: p.id }), p.relatedTo ? h('span', { class: 'sub', text: 'related: ' + p.relatedTo }) : null),
        h('td', { class: 'num', text: p.age == null ? '—' : String(p.age) }),
        h('td', { text: p.classification || '—' }),
        h('td', { text: p.eligible ? 'Yes' : 'No' }),
        h('td', { text: p.hce ? 'HCE' : 'NHCE' }),
        h('td', { text: p.key ? 'Key' : '—' }),
        h('td', { class: 'num', text: money(p.testingCompCents) }),
        h('td', { class: 'num', text: money(p.adpNumeratorCents) + ' (' + pct(p.adrBp) + ')' }),
        h('td', { class: 'num', text: money(p.acrNumeratorCents) + ' (' + pct(p.acrBp) + ')' }),
        h('td', { text: flags.length ? flags.join(' · ') : '—' }));
      tb.appendChild(tr);
    });
    t.appendChild(tb);
    wrap.appendChild(t);
    $('countsLine').textContent = r.counts.total + ' employees · ' + r.counts.eligible + ' eligible (' + r.counts.hce + ' HCE / ' + r.counts.nhce + ' NHCE) · ' + r.counts.key + ' key employee(s)' + (r.counts.excluded ? ' · ' + r.counts.excluded + ' excluded by class' : '');
  }

  /* ── results ── */
  function tile(kind, k, v, s) {
    return h('div', { class: 'tile ' + kind }, h('div', { class: 'tk', text: k }), h('div', { class: 'tv', text: v }), h('div', { class: 'ts', text: s }));
  }
  function pill(kind, text) { return h('span', { class: 'pill ' + kind, text: text }); }

  function cmpText(t) {
    if (t.deemedPass) return 'deemed to pass — no eligible NHCEs';
    return t.pass ? 'HCE ' + pct(t.hceAdpBp) + ' ≤ limit ' + pct(t.limitBp) : 'HCE ' + pct(t.hceAdpBp) + ' > limit ' + pct(t.limitBp);
  }

  function renderResults(r) {
    var adp = r.adp, acp = r.acp, th = r.topHeavy, cov = r.coverage;

    // tiles
    var tiles = $('summaryTiles'); clear(tiles);
    tiles.appendChild(tile(adp.pass ? 'pass' : 'fail', 'ADP test', adp.pass ? 'PASS' : 'FAIL', cmpText(adp)));
    if (!acp.applicable) tiles.appendChild(tile('na', 'ACP test', 'N/A', 'no match or after-tax'));
    else tiles.appendChild(tile(acp.pass ? 'pass' : 'fail', 'ACP test', acp.pass ? 'PASS' : 'FAIL', cmpText(acp)));
    if (th.exempt) tiles.appendChild(tile('na', 'Top-heavy', 'Exempt', 'safe harbor §416(g)(4)(H)'));
    else tiles.appendChild(tile(th.isTopHeavy ? 'fail' : 'pass', 'Top-heavy', th.isTopHeavy ? 'TOP-HEAVY' : 'Not top-heavy',
      'key share ' + th.ratioPct.toFixed(2) + '% of ' + (th.basis === 'balance' ? 'balances' : 'contributions')));
    tiles.appendChild(tile(cov.pass ? 'pass' : 'fail', '§410(b) coverage', cov.ratioPct.toFixed(2) + '%', cov.pass ? 'ratio percentage ≥ 70%' : 'below 70% — average benefit test needed'));

    // ADP card
    var adpBody = $('adpBody'); clear(adpBody);
    var adpCard = h('div', { class: 'rescard' });
    adpCard.appendChild(h('h3', null, 'ADP test (IRC §401(k)(3)) ', pill(adp.pass ? 'pass' : 'fail', adp.pass ? 'PASS' : 'FAIL')));
    var kv = h('div', { class: 'kv' },
      h('div', null, h('div', { class: 'k', text: 'NHCE ADP — ' + adp.nhceCount + ' NHCEs' + (r.plan.nhceMethod === 'prior' ? ' (prior-year input)' : '') }), h('div', { class: 'v', text: pct(adp.nhceAdpBp) })),
      h('div', null, h('div', { class: 'k', text: 'HCE limit (three-band statutory)' }), h('div', { class: 'v', text: pct(adp.limitBp) })),
      h('div', null, h('div', { class: 'k', text: 'HCE ADP — ' + adp.hceCount + ' HCEs' }), h('div', { class: 'v', text: pct(adp.hceAdpBp) })),
      h('div', null, h('div', { class: 'k', text: adp.pass ? 'Headroom' : 'Excess contributions (Step 1 total)' }), h('div', { class: 'v', text: adp.pass ? (adp.deemedPass ? '—' : pct(adp.headroomBp)) : money(adp.excess.totalExcess) })));
    adpCard.appendChild(kv);
    if (adp.deemedPass) adpCard.appendChild(h('p', { class: 'note', text: 'No eligible NHCEs in the test population: the ADP test is deemed satisfied (§1.401(k)-2(a)(1)(ii)); the limit shown does not apply.' }));
    var band = adp.nhceAdpBp <= 200 ? '2% or less → limit = 2 × NHCE = ' + pct(adp.limitBp)
      : adp.nhceAdpBp <= 800 ? 'more than 2% and up to 8% → limit = NHCE + 2.00%p = ' + pct(adp.limitBp)
      : 'more than 8% → limit = 125% of NHCE = ' + pct(adp.limitBp);
    adpCard.appendChild(h('p', { class: 'note', text: 'Band: ' + band + '. ' + (r.plan.nhceMethod === 'prior' ? 'Prior-year method: NHCE ADP is the prior-year input (' + pct(adp.nhceAdpBp) + '); current-year NHCE average ' + pct(adp.nhceAdpBpCurrent) + ' shown for reference.' : 'Current-year method: NHCE average of the ' + adp.nhceCount + ' eligible NHCE ADRs, each rounded to 0.01%p.') }));
    if (!adp.pass) adpCard.appendChild(h('p', { class: 'note', text: 'Excess contributions ' + money(adp.excess.totalExcess) + ' must be removed by the correction deadline (or recharacterized as catch-up where eligible) — see the Refunds & deadlines tab.' }));
    adpBody.appendChild(adpCard);

    // ACP card
    var acpBody = $('acpBody'); clear(acpBody);
    var acpCard = h('div', { class: 'rescard' });
    if (!acp.applicable) {
      acpCard.appendChild(h('h3', null, 'ACP test (IRC §401(m)(2)) ', pill('na', 'N/A')));
      acpCard.appendChild(h('p', { class: 'note', text: 'No employer matching contributions or after-tax employee contributions were found in the eligible population — the ACP test does not apply this year.' }));
    } else {
      acpCard.appendChild(h('h3', null, 'ACP test (IRC §401(m)(2)) ', pill(acp.pass ? 'pass' : 'fail', acp.pass ? 'PASS' : 'FAIL')));
      acpCard.appendChild(h('div', { class: 'kv' },
        h('div', null, h('div', { class: 'k', text: 'NHCE ACP — ' + acp.nhceCount + ' NHCEs' + (r.plan.nhceMethod === 'prior' ? ' (prior-year input)' : '') }), h('div', { class: 'v', text: pct(acp.nhceAdpBp) })),
        h('div', null, h('div', { class: 'k', text: 'HCE limit (three-band statutory)' }), h('div', { class: 'v', text: pct(acp.limitBp) })),
        h('div', null, h('div', { class: 'k', text: 'HCE ACP — ' + acp.hceCount + ' HCEs' }), h('div', { class: 'v', text: pct(acp.hceAdpBp) })),
        h('div', null, h('div', { class: 'k', text: acp.pass ? 'Headroom' : 'Excess aggregate contributions' }), h('div', { class: 'v', text: acp.pass ? (acp.deemedPass ? '—' : pct(acp.headroomBp)) : money(acp.excess.totalExcess) }))));
      if (acp.deemedPass) acpCard.appendChild(h('p', { class: 'note', text: 'No eligible NHCEs in the test population: the ACP test is deemed satisfied (§1.401(m)-2(a)(1)(ii)); the limit shown does not apply.' }));
      acpCard.appendChild(h('p', { class: 'note', text: 'ACR = (employer match + after-tax employee contributions) ÷ testing compensation, rounded to 0.01%p. Excess aggregate contributions cannot be recharacterized as catch-up.' }));
    }
    acpBody.appendChild(acpCard);

    // Top-heavy card
    var thBody = $('thBody'); clear(thBody);
    var thCard = h('div', { class: 'rescard' });
    thCard.appendChild(h('h3', null, 'Top-heavy test (IRC §416) ', th.exempt ? pill('na', 'EXEMPT') : pill(th.isTopHeavy ? 'fail' : 'pass', th.isTopHeavy ? 'TOP-HEAVY' : 'NOT TOP-HEAVY')));
    if (th.exempt) {
      thCard.appendChild(h('p', { class: 'note', text: th.note }));
    } else {
      thCard.appendChild(h('div', { class: 'kv' },
        h('div', null, h('div', { class: 'k', text: 'Key-employee share (' + (th.basis === 'balance' ? 'account balances' : 'YTD contributions proxy') + ')' }), h('div', { class: 'v', text: th.ratioPct.toFixed(2) + '%' })),
        h('div', null, h('div', { class: 'k', text: 'Key / all total' }), h('div', { class: 'v', text: money(th.keyTotalCents) + ' / ' + money(th.allTotalCents) })),
        h('div', null, h('div', { class: 'k', text: th.isTopHeavy ? 'Minimum contribution (' + pct(th.minPctBp) + ' of pay)' : 'Minimum contribution' }), h('div', { class: 'v', text: th.isTopHeavy ? money(th.minContributionCents) : '—' })),
        h('div', null, h('div', { class: 'k', text: 'Shortfall after contributions already provided' }), h('div', { class: 'v', text: th.isTopHeavy ? money(th.shortfallCents) : '—' }))));
      thCard.appendChild(h('p', { class: 'note', text: 'The plan is top-heavy when more than 60% of the value belongs to key employees (balances measured at the determination date — for a 2026 calendar plan year, 12/31/2025). ' + (th.isTopHeavy ? 'A top-heavy plan must give every non-key participant at least the lesser of 3% of compensation or the highest key-employee rate (' + pct(th.minPctBp) + ' here); match and nonelective contributions already in the census count toward it.' : 'The 60% threshold is not crossed, so no top-heavy minimum contribution is required for this year.') }));
    }
    var keyList = r.participants.filter(function (p) { return p.key; });
    if (keyList.length) {
      thCard.appendChild(h('p', { class: 'note', text: 'Key employees: ' + keyList.map(function (p) { return p.id + ' (' + (p.keyReason === 'owner5' ? '>' + '5% owner' : p.keyReason === 'owner1' ? '>1% owner over $150,000' : 'officer over $' + num(r.limits.keyOfficer)) + ')'; }).join(', ') + '.' }));
    }
    thBody.appendChild(thCard);

    // Coverage card
    var covBody = $('covBody'); clear(covBody);
    var covCard = h('div', { class: 'rescard' });
    covCard.appendChild(h('h3', null, '§410(b) coverage — ratio percentage ', pill(cov.pass ? 'pass' : 'fail', cov.pass ? 'PASS' : 'REVIEW')));
    covCard.appendChild(h('div', { class: 'kv' },
      h('div', null, h('div', { class: 'k', text: 'NHCEs benefiting' }), h('div', { class: 'v', text: cov.nhceBenefiting + ' / ' + cov.nhceTotal + ' (' + cov.nhcePct.toFixed(2) + '%)' })),
      h('div', null, h('div', { class: 'k', text: 'HCEs benefiting' }), h('div', { class: 'v', text: cov.hceBenefiting + ' / ' + cov.hceTotal + ' (' + cov.hcePct.toFixed(2) + '%)' })),
      h('div', null, h('div', { class: 'k', text: 'Ratio percentage' }), h('div', { class: 'v', text: cov.ratioPct.toFixed(2) + '%' })),
      h('div', null, h('div', { class: 'k', text: 'Test' }), h('div', { class: 'v', text: '≥ 70%' }))));
    covCard.appendChild(h('p', { class: 'note', text: cov.note + ' Excludable employees (under 21, under the service requirement, excluded classes, zero hours) are removed from both sides.' }));
    covBody.appendChild(covCard);

    // 402(g) / 415(c)
    var limitsBody = $('limitsBody'); clear(limitsBody);
    var lc = h('div', { class: 'rescard' });
    lc.appendChild(h('h3', null, '§402(g) excess deferrals and §415(c) excess annual additions ',
      pill(r.exc402g.length || r.exc415.length ? 'fail' : 'pass', r.exc402g.length || r.exc415.length ? 'EXCEPTIONS' : 'CLEAN')));
    if (r.exc402g.length) {
      lc.appendChild(h('p', { class: 'note', text: '§402(g) — deferrals above the ' + r.limits.year + ' limit of $' + num(r.limits.deferral) + ' plus any available catch-up. An excess deferral must be distributed (with allocable earnings) by April 15 of the following year or it is taxed twice.' }));
      lc.appendChild(h('div', { class: 'tablewrap' }, buildTable(['Employee', 'Status', 'Total deferrals', '402(g) excess', 'Fix deadline'],
        r.exc402g.map(function (x) { return [x.id, x.hce ? 'HCE' : 'NHCE', money(x.totalCents), money(x.excessCents), r.deadlines.deferral402gDeadline]; }), [''])));
    } else lc.appendChild(h('p', { class: 'note', text: '§402(g): no participant exceeds $' + num(r.limits.deferral) + ' plus their available catch-up limit.' }));
    if (r.exc415.length) {
      lc.appendChild(h('p', { class: 'note', text: '§415(c) — annual additions above the lesser of $' + num(r.limits.dc415) + ' or 100% of compensation (catch-up excluded). The excess is corrected by returning employer contributions; late correction carries a 10% excise.' }));
      lc.appendChild(h('div', { class: 'tablewrap' }, buildTable(['Employee', 'Status', 'Annual additions', '415(c) limit', 'Excess'],
        r.exc415.map(function (x) { return [x.id, x.hce ? 'HCE' : 'NHCE', money(x.annualAdditionsCents), money(x.limitCents), money(x.excessCents)]; }), [''])));
    } else lc.appendChild(h('p', { class: 'note', text: '§415(c): no participant exceeds $' + num(r.limits.dc415) + ' of annual additions.' }));
    limitsBody.appendChild(lc);
  }

  /* ── generic table builder (cells are strings or nodes; textContent only) ── */
  function buildTable(headers, rows, numeric) {
    var t = h('table', { class: 'tbl' });
    t.appendChild(h('thead', null, h('tr', null, headers.map(function (hd, i) {
      return h('th', { class: (numeric && numeric[i] === 'n') ? 'num' : '', text: hd });
    }))));
    var tb = h('tbody');
    rows.forEach(function (row) {
      var tr = h('tr', null, row.map(function (cell, i) {
        if (cell && cell.nodeType) { var td = h('td'); td.appendChild(cell); return td; }
        return h('td', { class: (numeric && numeric[i] === 'n') ? 'num' : '', text: cell });
      }));
      tb.appendChild(tr);
    });
    t.appendChild(tb);
    return t;
  }

  /* ── refunds & deadlines ── */
  function renderRefunds(r) {
    var adp = r.adp, acp = r.acp;
    var byId = {};
    r.participants.forEach(function (p) { byId[p.id] = p; });

    // header summary
    var head = $('refundHead'); clear(head);
    var adpExcess = adp.pass ? 0 : adp.excess.totalExcess;
    var acpExcess = acp.applicable && !acp.pass ? acp.excess.totalExcess : 0;
    var recharTotal = r.recharacterization.totalCents;
    var cashAdp = adpExcess - recharTotal;
    var kvg = h('div', { class: 'kv' },
      h('div', null, h('div', { class: 'k', text: 'ADP excess contributions' }), h('div', { class: 'v', text: money(adpExcess) })),
      h('div', null, h('div', { class: 'k', text: 'Recharacterized as catch-up' }), h('div', { class: 'v', text: money(recharTotal) })),
      h('div', null, h('div', { class: 'k', text: 'ACP excess aggregate contributions' }), h('div', { class: 'v', text: money(acpExcess) })),
      h('div', null, h('div', { class: 'k', text: 'Total cash distributions' }), h('div', { class: 'v', text: money(cashAdp + acpExcess) })));
    head.appendChild(h('div', { class: 'rescard' }, h('h3', null, 'Correction summary ', pill(adp.pass && (acp.pass || !acp.applicable) ? 'pass' : 'fail', adp.pass && (acp.pass || !acp.applicable) ? 'No correction required' : 'Correction required')), kvg));
    if (!adp.pass) {
      var lv = adp.excess;
      var sum = lv.refunds.reduce(function (s, x) { return s + x.cents; }, 0);
      head.appendChild(h('p', { class: 'note', text: 'Tie-out: Step 2 refunds ' + money(sum) + ' = Step 1 total excess ' + money(lv.totalExcess) + (sum === lv.totalExcess ? ' ✓ (difference $0.00)' : ' ✗ (difference ' + money(sum - lv.totalExcess) + ')') + '.' }));
    }

    // ADP leveling table
    var adpWrap = $('adpLvWrap'); clear(adpWrap);
    adpWrap.appendChild(h('h3', { text: 'ADP leveling — per HCE (Notice 97-2 two-step method)' }));
    if (adp.pass) {
      adpWrap.appendChild(h('p', { class: 'note', text: 'The ADP test passes — no excess contributions to level.' }));
    } else {
      var step1 = {}, refunds = {}, rechar = {}, finalCash = {};
      adp.excess.step1.forEach(function (s) { step1[s.id] = s; });
      adp.excess.refunds.forEach(function (s) { refunds[s.id] = s.cents; });
      r.recharacterization.rows.forEach(function (s) { rechar[s.id] = s; });
      r.adpRefundsFinal.forEach(function (s) { finalCash[s.id] = s.cents; });
      var hces = r.participants.filter(function (p) { return p.hce && p.eligible && p.testingCompCents > 0; });
      var rows = [], tot = { comp: 0, def: 0, red: 0, ref: 0, re: 0, cash: 0 };
      hces.forEach(function (p) {
        var s1 = step1[p.id] || { leveledBp: p.adrBp, reductionCents: 0 };
        var rf = refunds[p.id] || 0;
        var rc = rechar[p.id] ? rechar[p.id].recharacterizedCents : 0;
        var cash = finalCash[p.id] != null ? finalCash[p.id] : rf - rc;
        tot.comp += p.testingCompCents; tot.def += p.adpNumeratorCents; tot.red += s1.reductionCents; tot.ref += rf; tot.re += rc; tot.cash += cash;
        var cells = [
          h('td', null, h('span', { class: 'strong', text: p.id }), h('span', { class: 'sub', text: p.age != null ? 'age ' + p.age : '' })),
          h('td', { class: 'num', text: money(p.testingCompCents) }),
          h('td', { class: 'num', text: pct(p.adrBp) }),
          h('td', { class: 'num', text: money(p.adpNumeratorCents) }),
          h('td', { class: 'num', text: s1.leveledBp != null ? (Math.round(s1.leveledBp * 100) / 100 === Math.round(s1.leveledBp) ? pct(s1.leveledBp) : (s1.leveledBp / 100).toFixed(3) + '%') : '—' }),
          h('td', { class: 'num', text: money(s1.reductionCents) }),
          h('td', { class: 'num', text: money(rf) }),
          h('td', { class: 'num', text: money(rc) }),
          h('td', { class: 'num', text: money(cash) })
        ];
        rows.push(h('tr', { class: rf > 0 ? 'hl' : 'zero' }, cells));
      });
      rows.push(h('tr', { class: 'total' }, [
        h('td', { text: 'Total' }), h('td', { class: 'num', text: money(tot.comp) }), h('td', { class: 'num', text: '' }),
        h('td', { class: 'num', text: money(tot.def) }), h('td', { class: 'num', text: '' }), h('td', { class: 'num', text: money(tot.red) }),
        h('td', { class: 'num', text: money(tot.ref) }), h('td', { class: 'num', text: money(tot.re) }), h('td', { class: 'num', text: money(tot.cash) })]));
      var tbl = h('table', { class: 'tbl' });
      tbl.appendChild(h('thead', null, h('tr', null, ['HCE', 'Testing comp', 'ADR', 'Elective deferral', 'Step 1 leveled ADR', 'Step 1 reduction', 'Step 2 refund', 'Catch-up recharacterized', 'Cash distribution'].map(function (x, i) { return h('th', { class: i ? 'num' : '', text: x }); }))));
      tbl.appendChild(h('tbody', null, rows));
      var w = h('div', { class: 'tablewrap' }); w.appendChild(tbl); adpWrap.appendChild(w);
    }

    // ACP leveling table
    var acpWrap = $('acpLvWrap'); clear(acpWrap);
    acpWrap.appendChild(h('h3', { text: 'ACP leveling — excess aggregate contributions' }));
    if (!acp.applicable || acp.pass) {
      acpWrap.appendChild(h('p', { class: 'note', text: acp.applicable ? 'The ACP test passes — no excess aggregate contributions.' : 'ACP test not applicable.' }));
    } else {
      var step1a = {}, refa = {};
      acp.excess.step1.forEach(function (s) { step1a[s.id] = s; });
      acp.excess.refunds.forEach(function (s) { refa[s.id] = s.cents; });
      var hces2 = r.participants.filter(function (p) { return p.hce && p.eligible && p.testingCompCents > 0; });
      var rows2 = [], tot2 = { comp: 0, num: 0, red: 0, ref: 0 };
      hces2.forEach(function (p) {
        var s1 = step1a[p.id] || { leveledBp: p.acrBp, reductionCents: 0 };
        var rf = refa[p.id] || 0;
        tot2.comp += p.testingCompCents; tot2.num += p.acrNumeratorCents; tot2.red += s1.reductionCents; tot2.ref += rf;
        rows2.push(h('tr', { class: rf > 0 ? 'hl' : 'zero' }, [
          h('td', null, h('span', { class: 'strong', text: p.id })),
          h('td', { class: 'num', text: money(p.testingCompCents) }),
          h('td', { class: 'num', text: pct(p.acrBp) }),
          h('td', { class: 'num', text: money(p.acrNumeratorCents) }),
          h('td', { class: 'num', text: pct(Math.round(s1.leveledBp)) }),
          h('td', { class: 'num', text: money(s1.reductionCents) }),
          h('td', { class: 'num', text: money(rf) })
        ]));
      });
      rows2.push(h('tr', { class: 'total' }, [h('td', { text: 'Total' }), h('td', { class: 'num', text: money(tot2.comp) }), h('td', { class: 'num', text: '' }), h('td', { class: 'num', text: money(tot2.num) }), h('td', { class: 'num', text: '' }), h('td', { class: 'num', text: money(tot2.red) }), h('td', { class: 'num', text: money(tot2.ref) })]));
      var tbl2 = h('table', { class: 'tbl' });
      tbl2.appendChild(h('thead', null, h('tr', null, ['HCE', 'Testing comp', 'ACR', 'Match + after-tax', 'Step 1 leveled ACR', 'Step 1 reduction', 'Step 2 refund (ACP)'].map(function (x, i) { return h('th', { class: i ? 'num' : '', text: x }); }))));
      tbl2.appendChild(h('tbody', null, rows2));
      var w2 = h('div', { class: 'tablewrap' }); w2.appendChild(tbl2); acpWrap.appendChild(w2);
      acpWrap.appendChild(h('p', { class: 'note', text: 'Related matching contributions on refunded deferrals are forfeited if the plan provides; the ACP test itself uses the match before any such forfeiture.' }));
    }

    // Catch-up recharacterization
    var rcWrap = $('recharWrap'); clear(rcWrap);
    rcWrap.appendChild(h('h3', { text: 'Catch-up recharacterization (§414(v))' }));
    if (!r.recharacterization.rows.length) {
      rcWrap.appendChild(h('p', { class: 'note', text: 'No HCE refund was recharacterized as catch-up (none had unused catch-up room, or catch-up is turned off in Plan setup).' }));
    } else {
      rcWrap.appendChild(h('div', { class: 'tablewrap' }, buildTable(['HCE', 'Refund', 'Unused catch-up room', 'Recharacterized as catch-up', 'Cash distribution', 'Roth catch-up required (SECURE 2.0 §603)'],
        r.recharacterization.rows.map(function (x) { return [x.id, money(x.recharacterizedCents + x.distributedCents), money(x.capacityCents), money(x.recharacterizedCents), money(x.distributedCents), x.rothRequired ? 'Yes — prior-year pay over $' + num(r.limits.rothCatchUp) : 'No']; }), ['', 'n', 'n', 'n', 'n', ''])));
      if (r.recharacterization.rows.some(function (x) { return x.rothRequired; })) {
        rcWrap.appendChild(h('p', { class: 'note', text: 'SECURE 2.0 §603: a catch-up contribution by an employee whose prior-year FICA wages from the employer exceeded $' + num(r.limits.rothCatchUp) + ' must be a designated Roth contribution beginning in 2026. Recharacterizing the refund as pre-tax catch-up for these HCEs would not be permitted — confirm the Roth treatment and 1099-R reporting with payroll. This flag uses the prior-year compensation column as a proxy for FICA wages.' }));
      }
    }

    // Deadlines + excise
    var dlWrap = $('deadlineWrap'); clear(dlWrap);
    dlWrap.appendChild(h('h3', { text: 'Correction calendar and §4979 excise' }));
    var dl = r.deadlines;
    dlWrap.appendChild(h('div', { class: 'tablewrap' }, buildTable(['Date', 'Deadline'], [
      [dl.adpAcpDeadline, '2½-month deadline for corrective distributions & catch-up recharacterization (calendar-year plan) — no §4979 excise if met'],
      [dl.deferral402gDeadline, '§402(g) excess deferral distribution deadline (avoid double taxation)'],
      [dl.eacaDeadline + (r.plan.eaca ? '  ← EACA 6-month deadline applies' : ''), '6-month deadline for an eligible automatic contribution arrangement (EACA)'],
      [dl.outerLimit, '12-month outer limit — after this the plan is treated as failing §401(k)(3); EPCRS correction'],
      [dl.form5330Due, 'Form 5330 for the 10% §4979 excise — last day of the 15th month after the plan year end']
    ], ['', ''])));
    var ex = r.excise;
    var exBox = h('div', { class: 'rescard' });
    exBox.appendChild(h('h3', null, '§4979 excise on late correction ', pill(ex.exciseCents > 0 ? 'fail' : 'pass', ex.exciseCents > 0 ? 'EXCISE ' + money(ex.exciseCents) : 'No excise')));
    exBox.appendChild(h('div', { class: 'kv' },
      h('div', null, h('div', { class: 'k', text: 'Correction date used' }), h('div', { class: 'v', text: ex.correctionDate })),
      h('div', null, h('div', { class: 'k', text: r.plan.eaca ? 'EACA deadline (6 months)' : 'Deadline (2½ months)' }), h('div', { class: 'v', text: ex.effectiveDeadline })),
      h('div', null, h('div', { class: 'k', text: 'Excess contributions + aggregate' }), h('div', { class: 'v', text: money(ex.totalExcessCents) })),
      h('div', null, h('div', { class: 'k', text: '10% excise (§4979)' }), h('div', { class: 'v', text: money(ex.exciseCents) }))));
    exBox.appendChild(h('p', { class: 'note', text: ex.exciseCents > 0
      ? (ex.afterOuter ? 'The correction date is after the 12-month outer limit — the plan needs EPCRS correction and the 10% excise applies. Form 5330 is due ' + dl.form5330Due + '.'
        : 'The correction date is after the ' + ex.effectiveDeadline + ' deadline, so the employer owes a 10% excise on the excess contributions and excess aggregate contributions (' + money(ex.adpExcessCents) + ' + ' + money(ex.acpExcessCents) + '). Report it on Form 5330, due ' + dl.form5330Due + '.')
      : 'Correct by ' + ex.effectiveDeadline + (r.plan.eaca ? ' (EACA)' : '') + ' and no §4979 excise is due; Form 5330 is still due ' + dl.form5330Due + ' if any excise applies for other reasons. Change the correction date in Plan setup to test a late correction.' }));
    dlWrap.appendChild(exBox);
  }

  /* ── fix options ── */
  function renderFixes(r) {
    var f = r.fixes, adp = r.adp;
    var body = $('fixBody'); clear(body);
    var acpFail = r.acp.applicable && !r.acp.pass;
    if (adp.pass && !acpFail) {
      body.appendChild(h('div', { class: 'rescard' }, h('h3', null, 'ADP test passes ', pill('pass', 'NO FIX NEEDED')),
        h('p', { class: 'note', text: 'No excess contributions to correct. The safe harbor costs below still show what switching designs would cost on this census.' })));
    } else if (adp.pass) {
      body.appendChild(h('div', { class: 'rescard' }, h('h3', null, 'ADP test passes — ACP test fails ', pill('fail', 'ACP CORRECTION REQUIRED')),
        h('p', { class: 'note', text: 'Excess aggregate contributions of ' + money(r.acp.excess.totalExcess) + ' must still be corrected by the deadline (see Refunds & deadlines). The QNEC rows below model the ADP test only; a contribution fix for the ACP test is not modelled here.' })));
    }
    var qnecOff = adp.pass ? 'Not needed — ADP test passes' : (r.plan.nhceMethod === 'prior' ? 'Not available under prior-year testing' : 'Not enough at the 5% cap');
    var rows = [];
    rows.push(h('tr', { class: 'hl' }, [
      h('td', null, h('span', { class: 'strong', text: 'Refund (distribute excess)' }), h('span', { class: 'sub', text: 'Current method — no employer cost' })),
      h('td', { class: 'num', text: money(0) }),
      h('td', { class: 'num', text: money(f.refund.hceRefundCents) }),
      h('td', { text: 'HCEs bear the refund — ADP ' + money(f.refund.adpCents) + ' + ACP ' + money(f.refund.acpCents) + '; related match forfeited if the plan provides' })
    ]));
    rows.push(h('tr', { class: f.cheapestContributionFix === 'bottomUpQnec' ? 'hl' : '' }, [
      h('td', null, h('span', { class: 'strong', text: 'Bottom-up (targeted) QNEC' }), h('span', { class: 'sub', text: f.bottomUpQnec.feasible ? 'Up to 5% of pay to the lowest-paid NHCEs first' : qnecOff })),
      h('td', { class: 'num', text: f.bottomUpQnec.feasible ? money(f.bottomUpQnec.costCents) : '—' }),
      h('td', { class: 'num', text: f.bottomUpQnec.feasible ? String(f.bottomUpQnec.allocations.length) + ' NHCEs' : '—' }),
      h('td', { text: f.bottomUpQnec.feasible ? (f.cheapestContributionFix === 'bottomUpQnec' ? 'Lowest-cost contribution fix · keeps HCE deferrals intact' : 'Employer contribution to NHCEs') : (f.bottomUpQnec.note || '') })
    ]));
    rows.push(h('tr', { class: f.cheapestContributionFix === 'uniformQnec' ? 'hl' : '' }, [
      h('td', null, h('span', { class: 'strong', text: 'Uniform QNEC' }), h('span', { class: 'sub', text: f.uniformQnec.feasible ? pct(f.uniformQnec.qnecBp) + ' of pay for every eligible NHCE' : qnecOff })),
      h('td', { class: 'num', text: f.uniformQnec.feasible ? money(f.uniformQnec.costCents) : '—' }),
      h('td', { class: 'num', text: f.uniformQnec.feasible ? String(f.uniformQnec.allocations.length) + ' NHCEs' : '—' }),
      h('td', { text: f.uniformQnec.feasible ? 'Same % to every eligible NHCE — raises NHCE ADP by ' + pct(f.uniformQnec.qnecBp) : (f.uniformQnec.note || '') })
    ]));
    rows.push(h('tr', null, [
      h('td', null, h('span', { class: 'strong', text: 'Safe harbor 3% nonelective' }), h('span', { class: 'sub', text: 'Next plan year — removes ADP/ACP test and top-heavy minimum' })),
      h('td', { class: 'num', text: money(f.shNonelective3.costCents) }),
      h('td', { class: 'num', text: '3% of pay' }),
      h('td', { text: 'Every eligible employee (estimate on this census)' })
    ]));
    rows.push(h('tr', null, [
      h('td', null, h('span', { class: 'strong', text: 'Safe harbor basic match' }), h('span', { class: 'sub', text: 'Next plan year — 100% of first 3% + 50% of next 2%' })),
      h('td', { class: 'num', text: money(f.shBasicMatch.costCents) }),
      h('td', { class: 'num', text: 'up to 4% of pay' }),
      h('td', { text: 'Estimate at the current deferral pattern' })
    ]));
    var tbl = h('table', { class: 'tbl' });
    tbl.appendChild(h('thead', null, h('tr', null, ['Option', 'Employer cost', 'Size', 'Notes'].map(function (x, i) { return h('th', { class: i === 1 || i === 2 ? 'num' : '', text: x }); }))));
    tbl.appendChild(h('tbody', null, rows));
    body.appendChild(h('div', { class: 'tablewrap' }, tbl));
    if (f.cheapestContributionFix) {
      var names = { bottomUpQnec: 'Bottom-up QNEC', uniformQnec: 'Uniform QNEC', shNonelective3: '3% safe harbor nonelective', shBasicMatch: 'Safe harbor basic match' };
      body.appendChild(h('p', { class: 'note', text: 'Lowest-cost contribution fix on this census: ' + (names[f.cheapestContributionFix] || f.cheapestContributionFix) + '. Required NHCE ADP to pass with the current HCE average: ' + pct(f.targetNhceBp) + '.' }));
    } else if (!adp.pass && f.targetNhceBp != null) {
      body.appendChild(h('p', { class: 'note', text: 'No QNEC option cures this year’s failure on this census. NHCE ADP needed for the current HCE average to pass: ' + pct(f.targetNhceBp) + '. The safe harbor rows are next-year designs, not a correction for this plan year.' }));
    }

    var bu = $('fixBottomUp'); clear(bu);
    if (f.bottomUpQnec.feasible && f.bottomUpQnec.allocations.length && !adp.pass) {
      bu.appendChild(h('h3', { text: 'Bottom-up QNEC allocation (lowest-paid NHCE first, 5% per-person cap)' }));
      bu.appendChild(h('div', { class: 'tablewrap' }, buildTable(['Employee', 'QNEC dollars', 'QNEC % of pay'],
        f.bottomUpQnec.allocations.map(function (a) { return [a.id, money(a.qnecCents), pct(a.qnecBp) + (a.qnecBp >= 500 ? ' (cap)' : '')]; }), ['', 'n', 'n'])));
      bu.appendChild(h('p', { class: 'note', text: 'Total ' + money(f.bottomUpQnec.costCents) + ' across ' + f.bottomUpQnec.allocations.length + ' NHCEs. A QNEC counted in the ADP test is limited to the greater of 5% of compensation or twice the plan’s representative contribution rate.' }));
    }
    var un = $('fixUniform'); clear(un);
    if (f.uniformQnec.feasible && !adp.pass) {
      un.appendChild(h('p', { class: 'note', text: 'Uniform QNEC: ' + pct(f.uniformQnec.qnecBp) + ' of pay for each of ' + f.uniformQnec.allocations.length + ' eligible NHCEs, total ' + money(f.uniformQnec.costCents) + '.' }));
    }
  }

  /* ── reports ── */
  function noticeFor(r, id) {
    var p = r.participants.filter(function (x) { return x.id === id; })[0];
    if (!p) return null;
    var adpRef = 0, rechar = 0, acpRef = 0;
    if (!r.adp.pass) {
      var fr = r.adpRefundsFinal.filter(function (x) { return x.id === id; })[0];
      adpRef = fr ? fr.cents : 0;
      r.recharacterization.rows.forEach(function (x) { if (x.id === id) rechar = x.recharacterizedCents; });
    }
    if (r.acp.applicable && !r.acp.pass) {
      var ar = r.acp.excess.refunds.filter(function (x) { return x.id === id; })[0];
      acpRef = ar ? ar.cents : 0;
    }
    return { p: p, adpRef: adpRef, rechar: rechar, acpRef: acpRef, total: adpRef + acpRef, rothRequired: r.recharacterization.rows.some(function (x) { return x.id === id && x.rothRequired; }) };
  }

  function noticeIDs(r) {
    var ids = [];
    if (!r.adp.pass) r.adpRefundsFinal.forEach(function (x) { var n = noticeFor(r, x.id); if (n && (n.adpRef > 0 || n.rechar > 0)) if (ids.indexOf(x.id) < 0) ids.push(x.id); });
    if (r.acp.applicable && !r.acp.pass) r.acp.excess.refunds.forEach(function (x) { if (x.cents > 0 && ids.indexOf(x.id) < 0) ids.push(x.id); });
    return ids;
  }

  function renderReports(r) {
    var sel = $('noticeSelect'); clear(sel);
    var ids = noticeIDs(r);
    if (!ids.length) { sel.appendChild(h('option', { value: '', text: 'No participant has a cash distribution' })); }
    else ids.forEach(function (id) { sel.appendChild(h('option', { value: id, text: id + ' — ADP ' + money(noticeFor(r, id).adpRef) + (noticeFor(r, id).rechar ? ' · catch-up ' + money(noticeFor(r, id).rechar) : '') + ' · ACP ' + money(noticeFor(r, id).acpRef) })); });
    renderNoticePreview();

    var sum = $('reportSummary'); clear(sum);
    sum.appendChild(h('p', { class: 'note', text: 'Report pack: the print button saves the Test results and Refunds & deadlines panels as a PDF with your browser’s print dialog. The CSV files hold the per-participant correction schedule, the Form 5330 worksheet and the full result JSON.' }));
  }

  function renderNoticePreview() {
    var r = state.result; var box = $('noticePreview'); clear(box);
    if (!r) return;
    var id = $('noticeSelect').value;
    if (!id) { box.appendChild(h('p', { class: 'note', text: 'No corrective distribution notice to show.' })); return; }
    var n = noticeFor(r, id); if (!n) return;
    box.appendChild(h('h3', { text: 'Corrective distribution notice — draft' }));
    box.appendChild(h('p', { class: 'note', text: 'Plan year ' + r.plan.year + ' · 401(k) plan · issued to the participant identified by Employee ID only (names are never stored).' }));
    var dl = h('dl');
    function row(k, v) { dl.appendChild(h('dt', { text: k })); dl.appendChild(h('dd', { text: v })); }
    row('Participant', n.p.id);
    row('Plan year', String(r.plan.year));
    row('ADP corrective distribution (cash, pre-tax)', money(n.adpRef));
    if (n.rechar > 0) row('Recharacterized as catch-up (excluded from the ADP test)', money(n.rechar) + (n.rothRequired ? ' — must be designated Roth (SECURE 2.0 §603)' : ''));
    row('ACP excess aggregate contributions (cash)', money(n.acpRef));
    row('Total cash distribution', money(n.total));
    row('Plan deadline', r.plan.eaca ? 'June 30, ' + (r.plan.year + 1) + ' (EACA 6-month deadline)' : 'March 15, ' + (r.plan.year + 1) + ' (2½ months after the plan year end)');
    row('Tax reporting', 'The plan reports the distribution on Form 1099-R. Corrective distributions of excess contributions and excess aggregate contributions are taxable in the year distributed; confirm the distribution code with the plan administrator.');
    box.appendChild(dl);
  }

  /* ── CSV / downloads ── */
  function csvCell(v) {
    var s = v == null ? '' : String(v);
    // text cells come from the census (Employee ID): stop a spreadsheet from running them as formulas; plain numbers are untouched
    if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = "'" + s;
    if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
    return s;
  }
  function download(name, text, type) {
    var blob = new Blob([text], { type: type || 'text/csv;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = h('a', { href: url, download: name, style: 'display:none' });
    D.body.appendChild(a); a.click();
    setTimeout(function () { D.body.removeChild(a); URL.revokeObjectURL(url); }, 500);
  }
  function centToPlain(c) { return (c / 100).toFixed(2); }

  function correctionScheduleCSV() {
    var r = state.result; if (!r) return '';
    var lines = [['Employee ID', 'Plan Year', 'Test', 'Type', 'Excess contribution ($)', 'Recharacterized as catch-up ($)', 'Cash distribution ($)', 'Catch-up must be Roth', 'Deadline'].join(',')];
    if (!r.adp.pass) {
      r.adpRefundsFinal.forEach(function (x) {
        var rc = r.recharacterization.rows.filter(function (y) { return y.id === x.id; })[0];
        var re = rc ? rc.recharacterizedCents : 0;
        var roth = rc && rc.rothRequired ? 'Yes' : '';
        if (x.totalCents > 0) lines.push([x.id, r.plan.year, 'ADP', 'Excess contribution', centToPlain(x.totalCents), centToPlain(re), centToPlain(x.cents), roth, r.excise.effectiveDeadline].map(csvCell).join(','));
      });
    }
    if (r.acp.applicable && !r.acp.pass) {
      r.acp.excess.refunds.forEach(function (x) {
        if (x.cents > 0) lines.push([x.id, r.plan.year, 'ACP', 'Excess aggregate contribution', centToPlain(x.cents), '0.00', centToPlain(x.cents), '', r.excise.effectiveDeadline].map(csvCell).join(','));
      });
    }
    lines.push(['TOTAL', r.plan.year, '', '', centToPlain(r.excise.totalExcessCents), centToPlain(r.recharacterization.totalCents), centToPlain((r.adp.pass ? 0 : r.adp.excess.totalExcess - r.recharacterization.totalCents) + (r.acp.applicable && !r.acp.pass ? r.acp.excess.totalExcess : 0)), '', ''].map(csvCell).join(','));
    return lines.join('\n') + '\n';
  }

  function form5330CSV() {
    var r = state.result; if (!r) return '';
    var ex = r.excise, dl = r.deadlines;
    var rows = [
      ['Form 5330 worksheet — §4979 excise tax on excess contributions', ''],
      ['Plan year', r.plan.year],
      ['Plan year end', dl.yearEnd],
      ['Correction deadline (' + (r.plan.eaca ? 'EACA 6 months' : '2½ months') + ')', ex.effectiveDeadline],
      ['Correction date used', ex.correctionDate],
      ['ADP excess contributions', centToPlain(ex.adpExcessCents)],
      ['ACP excess aggregate contributions', centToPlain(ex.acpExcessCents)],
      ['Total excess contributions and excess aggregate contributions', centToPlain(ex.totalExcessCents)],
      ['Late (after deadline)', ex.afterDeadline ? 'Yes' : 'No'],
      ['§4979 10% excise due', centToPlain(ex.exciseCents)],
      ['Form 5330 due date (15th month end after plan year end)', dl.form5330Due],
      ['', ''],
      ['Participant-level detail', ''],
      ['Employee ID', 'ADP cash distribution', 'ACP cash distribution', 'Catch-up recharacterized'],
    ];
    if (!r.adp.pass) r.adpRefundsFinal.forEach(function (x) {
      var rc = r.recharacterization.rows.filter(function (y) { return y.id === x.id; })[0];
      var acp = 0;
      if (r.acp.applicable && !r.acp.pass) { var a = r.acp.excess.refunds.filter(function (y) { return y.id === x.id; })[0]; acp = a ? a.cents : 0; }
      if (x.cents + acp + (rc ? rc.recharacterizedCents : 0) > 0) rows.push([x.id, centToPlain(x.cents), centToPlain(acp), centToPlain(rc ? rc.recharacterizedCents : 0)]);
    });
    return rows.map(function (row) { return row.map(csvCell).join(','); }).join('\n') + '\n';
  }

  function noticeCSV() {
    var r = state.result; if (!r) return '';
    var ids = noticeIDs(r);
    var lines = ['Employee ID,Plan Year,ADP cash distribution ($),Catch-up recharacterized ($),ACP cash distribution ($),Total cash distribution ($),Catch-up must be Roth'].join(',');
    ids.forEach(function (id) {
      var n = noticeFor(r, id);
      lines += '\n' + [n.p.id, r.plan.year, centToPlain(n.adpRef), centToPlain(n.rechar), centToPlain(n.acpRef), centToPlain(n.total), n.rothRequired ? 'Yes' : ''].map(csvCell).join(',');
    });
    return lines + '\n';
  }

  function resultsJSON() {
    var r = state.result; if (!r) return '{}';
    return JSON.stringify({ generatedAt: new Date().toISOString(), basisDate: r.basisDate, version: r.version, plan: r.plan, limits: r.limits,
      counts: r.counts, adp: r.adp, acp: r.acp, recharacterization: r.recharacterization, adpRefundsFinal: r.adpRefundsFinal,
      topHeavy: r.topHeavy, coverage: r.coverage, exc402g: r.exc402g, exc415: r.exc415, deadlines: r.deadlines, excise: r.excise, fixes: r.fixes, warnings: r.warnings }, null, 2);
  }

  /* ── sticky bar ── */
  function renderSticky(r) {
    var bar = $('stickyBar');
    bar.hidden = false;
    bar.className = 'stickybar ' + (!r.adp.pass ? 'fail' : (r.acp.applicable && !r.acp.pass ? 'fail' : 'pass'));
    $('stickyTitle').textContent = 'ADP ' + (r.adp.pass ? 'PASS' : 'FAIL') + (r.acp.applicable ? ' · ACP ' + (r.acp.pass ? 'PASS' : 'FAIL') : '');
    $('stickyValue').textContent = r.adp.pass ? (r.adp.deemedPass ? 'Deemed pass — no NHCEs' : 'HCE ' + pct(r.adp.hceAdpBp) + ' ≤ ' + pct(r.adp.limitBp)) : ('Excess ' + money(r.adp.excess.totalExcess));
    $('stickySub').textContent = (r.topHeavy.exempt ? 'Top-heavy exempt' : (r.topHeavy.isTopHeavy ? 'Top-heavy ' + r.topHeavy.ratioPct.toFixed(2) + '%' : 'Not top-heavy')) + ' · coverage ' + r.coverage.ratioPct.toFixed(2) + '%';
  }

  /* ───────────── events ───────────── */
  function wire() {
    $('btnSample').addEventListener('click', loadSample);
    if ($('btnSampleHero')) $('btnSampleHero').addEventListener('click', function () {
      loadSample();
      var el = $('workbench'); if (el && el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    $('btnChoose').addEventListener('click', function () { $('fileInput').click(); });
    if ($('ebUpload')) $('ebUpload').addEventListener('click', function () { $('fileInput').click(); });
    $('fileInput').addEventListener('change', function (e) {
      handleFiles(e.target.files);
      e.target.value = ''; // otherwise choosing the same (corrected) file again fires no 'change' and the old results stay on screen
    });
    $('btnPasteToggle').addEventListener('click', function () {
      var w = $('pasteWrap'); var open = w.classList.toggle('hidden');
      this.setAttribute('aria-expanded', w.classList.contains('hidden') ? 'false' : 'true');
    });
    $('btnParsePaste').addEventListener('click', function () {
      var txt = $('pasteBox').value;
      if (!txt.trim()) { $('pasteMsg').textContent = 'Paste cells from Excel first.'; return; }
      try {
        var parsed = CENSUS.parseDelimited(txt);
        var table = CENSUS.prepareTable(parsed.rows, { planYear: Number(state.plan.year) });
        $('pasteMsg').textContent = table.rows.length + ' rows parsed.';
        loadTable(table, 'pasted table');
      } catch (err) { $('pasteMsg').textContent = 'Could not parse: ' + err.message; }
    });
    var dz = $('dropZone');
    dz.addEventListener('click', function () { $('fileInput').click(); });
    dz.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('fileInput').click(); } });
    ['dragenter', 'dragover'].forEach(function (ev) { dz.addEventListener(ev, function (e) { e.preventDefault(); dz.classList.add('over'); }); });
    ['dragleave', 'drop'].forEach(function (ev) { dz.addEventListener(ev, function (e) { e.preventDefault(); dz.classList.remove('over'); }); });
    dz.addEventListener('drop', function (e) { if (e.dataTransfer && e.dataTransfer.files) handleFiles(e.dataTransfer.files); });

    PLAN_FIELDS.forEach(function (f) {
      var el = $(f[0]); if (!el) return;
      var ev = (f[2] === 'bool' || el.tagName === 'SELECT') ? 'change' : 'input';
      el.addEventListener(ev, readPlanFromForm);
      if (ev === 'input') el.addEventListener('change', readPlanFromForm);
    });
    $('btnPlanDefault').addEventListener('click', function () {
      var keepYear = state.plan.year;
      state.plan = Object.assign({}, NDT.DEFAULT_PLAN, { year: keepYear });
      syncFormFromPlan(); rebuildEmployees(); run();
    });
    $('btnToPlan').addEventListener('click', function () { setTab('plan'); });
    $('stickyGo').addEventListener('click', function () { setTab(state.result ? 'results' : 'census'); var el = $('workbench'); if (el && el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'start' }); });

    $('btnPrint').addEventListener('click', function () {
      D.body.classList.remove('printing-notice');
      ['results', 'refunds'].forEach(function (t) { $('panel-' + t).hidden = false; });
      window.print();
    });
    $('btnCsvSchedule').addEventListener('click', function () { if (state.result) download('401k-ndt-correction-schedule-' + state.plan.year + '.csv', correctionScheduleCSV()); });
    $('btnCsv5330').addEventListener('click', function () { if (state.result) download('401k-ndt-form5330-worksheet-' + state.plan.year + '.csv', form5330CSV()); });
    $('btnCsvJson').addEventListener('click', function () { if (state.result) download('401k-ndt-results-' + state.plan.year + '.json', resultsJSON(), 'application/json'); });
    $('btnCsvNotice').addEventListener('click', function () { if (state.result) download('401k-ndt-participant-notices-' + state.plan.year + '.csv', noticeCSV()); });
    $('noticeSelect').addEventListener('change', renderNoticePreview);
    $('btnPrintNotice').addEventListener('click', function () {
      D.body.classList.add('printing-notice');
      $('panel-reports').hidden = false;
      window.print();
    });

    // print: make results + refunds visible regardless of active tab (also for Ctrl/Cmd+P), then put the tabs back
    window.addEventListener('beforeprint', function () {
      if (D.body.classList.contains('printing-notice')) return;
      ['results', 'refunds'].forEach(function (t) { $('panel-' + t).hidden = false; });
    });
    window.addEventListener('afterprint', function () {
      D.body.classList.remove('printing-notice');
      setTab(currentTab);
    });
  }

  function init() {
    wireTabs(); wire();
    syncFormFromPlan();
    setTab('census');
    var sb = $('stickyBar'); sb.hidden = true;
    // first visit: load the worked sample automatically so the workbench opens filled in (banner marks it as example data)
    if (!state.table && window.LOODA_NDT_SAMPLE_CSV) {
      try { loadSample(); } catch (err) { /* leave the empty state if the sample cannot be parsed */ }
    }
  }
  if (D.readyState === 'loading') D.addEventListener('DOMContentLoaded', init); else init();
})();
