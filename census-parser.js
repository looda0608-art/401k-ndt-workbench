/*!
 * LoodaCensus — shared census CSV / XLSX parser, column mapper and privacy filter.
 * Built for the 401(k) Nondiscrimination Testing Workbench; the same module is
 * reused by the §125 NDT workbench and the office workbook generators.
 *
 * Privacy: SSN and employee-name columns are removed at parse time and never stored.
 * DOB is used only to compute age at plan-year end and is then removed as well.
 * Every value that reaches the page is rendered with textContent (no innerHTML).
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.LoodaCensus = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /* ────────────────────────── field definitions & aliases ────────────────────────── */
  var FIELD_DEFS = [
    { key: 'id', label: 'Employee ID', aliases: ['employeeid', 'empid', 'id', 'employeenumber', 'employee#', 'eeid', 'empnumber', 'employeecode', 'participantid', 'employeeno', 'empno', 'eid', 'employeenumberid', 'idnumber'] },
    { key: 'age', label: 'Age (or compute from DOB)', aliases: ['age', 'ageatyearend', 'ageyearend', 'ageat12', 'participantage'] },
    { key: 'hours', label: 'Hours of Service', aliases: ['hoursofservice', 'hours', 'hosc', 'hourspaid', 'servicehours', 'totalhours', 'hours worked', 'hoursworked'] },
    { key: 'comp', label: 'Compensation (testing)', aliases: ['compensation', 'comp', 'salary', 'wages', 'grosspay', 'grosswages', 'testingcompensation', 'totalcompensation', 'annualcompensation', 'totalcomp', 'eligiblecompensation', 'pay', 'fycompensation', 'ytdcompensation', 'plancompensation'] },
    { key: 'priorComp', label: 'Prior-year compensation (HCE lookback)', aliases: ['prioryearcompensation', 'priorcomp', 'priorcompensation', 'pycomp', 'prevyearcomp', 'previousyearcomp', 'prevyearcompensation', 'priorannualcompensation', 'lastyearcomp', 'compensationprevyear', 'lookbackcompensation', 'prioryearcomp', 'prioryearwages'] },
    { key: 'preTax', label: 'Pre-tax deferral', aliases: ['pretaxdeferral', 'pretax', 'pretax401k', 'pretaxdeferrals', 'deferral', 'electivedeferral', 'electivedeferrals', '401kdeferral', '401k', 'employeedeferral', 'salaryreduction', 'pretaxcontribution', 'pretaxcontributions', 'deferrals', 'deferral401k', 'pretaxdeferralamount'] },
    { key: 'roth', label: 'Roth deferral', aliases: ['rothdeferral', 'roth', 'roth401k', 'rothdeferrals', 'rothcontribution', 'rothcontribution', 'rothamount', 'rothdeferralamount'] },
    { key: 'catchUp', label: 'Catch-up deferral (designated)', aliases: ['catchupdeferral', 'catchup', 'catchupcontributions', 'catchupcontribution', 'catchup401k', 'catchupdeferrals', 'age50catchup', 'catchupamount'] },
    { key: 'match', label: 'Employer match', aliases: ['employermatch', 'match', 'employermatching', 'matchingcontribution', 'matchingcontributions', 'employermatchingcontribution', 'employermatchcontribution', 'matching', 'employer match amount'] },
    { key: 'nonelective', label: 'Employer nonelective / QNEC', aliases: ['employernonelective', 'nonelective', 'employernonelectivecontribution', 'nonelectivecontribution', 'nonelectivecontributions', 'profitsharing', 'employerprofitsharing', 'profitsharingcontribution', 'qnec', 'employer nonelective/qnec', 'employernonelectiveqnec', 'employerprofit sharing', 'employernonelectiveqnec'] },
    { key: 'afterTax', label: 'After-tax employee contributions', aliases: ['aftertaxcontributions', 'aftertax', 'aftertaxemployeecontributions', 'voluntaryaftertax', 'aftertaxcontribution', 'aftertaxemployee', 'aftertaxcontrib', 'employe aftertax', 'employe after tax'] },
    { key: 'ownership', label: 'Ownership %', aliases: ['ownership', 'ownershippct', 'ownershippercentage', 'ownership%', 'owner%', 'ownerpct', 'stockownership', 'ownershippercent', 'owner', 'votingstock'] },
    { key: 'officer', label: 'Officer flag', aliases: ['officer', 'officerflag', 'isofficer', 'officery/n', 'officeryn', 'officer?', 'is officer'] },
    { key: 'classification', label: 'Job classification / union / employee type', aliases: ['jobclassification', 'classification', 'employeetype', 'employeeclassification', 'unionstatus', 'union', 'class', 'jobcategory', 'jobtitle', 'position', 'department', 'category', 'employeegroup', 'status'] },
    { key: 'eligible', label: 'Eligible override (Y/N, optional)', aliases: ['eligible', 'eligibleflag', 'planeligible', 'eligibleyn', 'eligibley/n'] }, // not 'participant' / 'participating': a non-deferring employee is still eligible
    { key: 'entryDate', label: 'Plan entry date (optional)', aliases: ['planentrydate', 'entrydate', 'dateofentry', 'entry'] },
    { key: 'hireDate', label: 'Hire date', aliases: ['hiredate', 'dateofhire', 'hire', 'originalhiredate', 'startdate', 'dateofemployment', 'hiredt'] },
    { key: 'terminationDate', label: 'Termination date', aliases: ['terminationdate', 'dateoftermination', 'termdate', 'termination', 'enddate', 'dateofterm', 'term'] },
    { key: 'relatedTo', label: 'Related employee ID (§318 family)', aliases: ['relatedto', 'relatedemployeeid', 'relatedtoid', 'familyof', 'familyemployeeid', 'relatedemployee', 'relativeid'] },
    { key: 'relationship', label: 'Relationship (Spouse/Child/Parent)', aliases: ['relationship', 'familyrelationship', 'relation', 'relationship to owner'] },
    { key: 'balance', label: 'Account balance at determination date (top-heavy ratio)', aliases: ['accountbalance', 'balance', 'balances', 'vestedbalance', 'accountbal', 'endingbalance', 'planbalance', 'totalbalance'] }
  ];

  var SENSITIVE_BLOCK_WORDS = ['department', 'job', 'plan', 'company', 'division', 'location', 'class', 'classification', 'costcenter', 'group', 'benefit', 'option', 'fund', 'account', 'bank', 'position', 'title', 'org', 'unit', 'project', 'vendor', 'client', 'customer', 'schedule', 'employer', 'carrier', 'provider', 'pay', 'team', 'branch', 'region', 'file'];

  function normHeader(s) {
    return String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9%]/g, '');
  }
  function lowerTrim(s) {
    return String(s == null ? '' : s).toLowerCase().replace(/\s+/g, ' ').trim();
  }

  /* ────────────────────────── CSV / TSV parsing ────────────────────────── */
  /** RFC-4180 style parser (quoted fields, embedded commas/newlines, "" escapes). */
  function parseDelimited(text, delimiter) {
    text = String(text == null ? '' : text);
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1); // strip BOM
    // auto-detect delimiter from the first line (outside quotes, simplified)
    if (!delimiter) {
      var first = text.split(/\r?\n/)[0] || '';
      var counts = { ',': 0, '\t': 0, ';': 0 };
      var inQ = false;
      for (var k = 0; k < first.length; k++) {
        var ch = first[k];
        if (ch === '"') inQ = !inQ;
        else if (!inQ && counts[ch] !== undefined) counts[ch]++;
      }
      if (counts['\t'] > counts[','] && counts['\t'] >= counts[';']) delimiter = '\t';
      else if (counts[';'] > counts[',']) delimiter = ';';
      else delimiter = ',';
    }
    var rows = [], row = [], cell = '', inQuotes = false;
    for (var i = 0; i < text.length; i++) {
      var c = text[i];
      if (inQuotes) {
        if (c === '"') {
          if (text[i + 1] === '"') { cell += '"'; i++; }
          else inQuotes = false;
        } else cell += c;
      } else if (c === '"' && cell === '') {
        inQuotes = true;
      } else if (c === delimiter) {
        row.push(cell); cell = '';
      } else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(cell); cell = '';
        rows.push(row); row = [];
      } else cell += c;
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    return { rows: rows, delimiter: delimiter };
  }

  /* ────────────────────────── XLSX via SheetJS ────────────────────────── */
  function workbookToSheets(buffer) {
    var X = (typeof globalThis !== 'undefined' && globalThis.XLSX) || (typeof window !== 'undefined' && window.XLSX);
    if (!X) throw new Error('SheetJS (XLSX) is not loaded');
    var wb = X.read(new Uint8Array(buffer), { type: 'array', cellDates: true, dense: false });
    var sheets = [];
    for (var i = 0; i < wb.SheetNames.length; i++) {
      var name = wb.SheetNames[i];
      var ws = wb.Sheets[name];
      var aoa = X.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '', blankrows: false });
      sheets.push({ name: name, rows: aoa });
    }
    return sheets;
  }

  /* ────────────────────────── cell helpers ────────────────────────── */
  function cellToText(v) {
    if (v == null) return '';
    if (v instanceof Date) return v.toISOString().slice(0, 10);
    return String(v).trim();
  }
  /** Parse "$1,234.56", "(500)", " 42 " → number; blank / dash / N/A → null. */
  function parseAmount(v) {
    if (v == null) return null;
    if (typeof v === 'number') return isFinite(v) ? v : null;
    var s = String(v).trim();
    if (!s || /^(n\/?a|na|none|nil|-|—|–|\.)$/i.test(s)) return null;
    var neg = false;
    if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
    s = s.replace(/[$,\s%]/g, '');
    if (s === '' || s === '-') return neg ? 0 : null;
    if (/^-/.test(s)) { neg = !neg; s = s.slice(1); }
    if (!/^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(s)) return null; // 24500 · 24500. · .5 · 1.45E+06
    var n = parseFloat(s);
    if (!isFinite(n)) return null;
    return neg ? -n : n;
  }
  /** true when a cell holds something that is neither blank nor a readable amount ("24500 USD", "24,500*"). */
  function isUnreadableAmount(v) {
    if (v == null) return false;
    if (typeof v === 'number') return !isFinite(v);
    var s = String(v).trim();
    if (!s || /^(n\/?a|na|none|nil|-|—|–|\.)$/i.test(s)) return false;
    return parseAmount(v) == null;
  }
  function toCents(v) {
    var n = parseAmount(v);
    if (n == null) return null;
    return Math.round(n * 100);
  }
  function parsePercent(v) {
    var n = parseAmount(v);
    if (n == null) return null;
    return n; // caller decides whether values are already in percent points
  }
  function parseDateValue(v) {
    if (v == null || v === '') return null;
    if (v instanceof Date && !isNaN(v)) return new Date(Date.UTC(v.getFullYear(), v.getMonth(), v.getDate()));
    if (typeof v === 'number' && v > 20000 && v < 80000) {
      // Excel serial date (1900 date system)
      var ms = Math.round((v - 25569) * 86400 * 1000);
      return new Date(ms);
    }
    var s = String(v).trim();
    if (!s) return null;
    var m = /^(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})/.exec(s);
    if (m) return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    m = /^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})$/.exec(s);
    if (m) {
      var y = +m[3]; if (y < 100) y += (y > 40 ? 1900 : 2000);
      var mm = +m[1], dd = +m[2];
      if (mm > 12) { var t = mm; mm = dd; dd = t; } // DD/MM/YYYY fallback
      return new Date(Date.UTC(y, mm - 1, dd));
    }
    var d = new Date(s);
    if (!isNaN(d)) return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
    return null;
  }
  /** Age at Dec 31 of the plan year (full years): at year end everyone has had their birthday that year. */
  function ageFromDob(dob, planYear) {
    var d = parseDateValue(dob);
    if (!d) return null;
    var age = planYear - d.getUTCFullYear();
    if (age < 0 || age > 120) return null;
    return age;
  }
  function parseYesNo(v) {
    if (typeof v === 'boolean') return v;
    var s = lowerTrim(v);
    if (!s) return null;
    if (['y', 'yes', 'true', '1', 'x'].indexOf(s) >= 0) return true;
    if (['n', 'no', 'false', '0'].indexOf(s) >= 0) return false;
    return null;
  }

  /* ────────────────────────── sensitive-column detection ────────────────────────── */
  function isSsnHeader(header) {
    var h = normHeader(header);
    return /ssn|socialsecurity/.test(h) || /^socialsec|^socsec/.test(h) || /^ss(no|num|number|card)?$/.test(h) ||
      /^(tin|itin|taxid|taxidnumber|taxpayerid|nationalid)$/.test(h);   // "SS #", "Social Sec. No.", "Tax ID"
  }
  function isNameHeader(header) {
    var n = normHeader(header);
    if (isSsnHeader(header)) return false;
    if (['name', 'employeename', 'fullname', 'firstname', 'lastname', 'employeefullname', 'employeenamefirst', 'legalname', 'firstnamelegal', 'lastnamelegal', 'namefirst', 'namelast', 'eno', 'name', 'employee', 'first', 'last'].indexOf(n) >= 0) return true;
    // "name" anywhere in the header ("Name (Last, First)", "Full Name (Legal)", "First Name/MI"), not only at the end
    if (/name/.test(n) && !SENSITIVE_BLOCK_WORDS.some(function (w) { return n.indexOf(w) >= 0; })) return true;
    return false;
  }

  /* ────────────────────────── header detection + auto mapping ────────────────────────── */
  function findHeaderRow(rows) {
    for (var i = 0; i < Math.min(rows.length, 12); i++) {
      var r = rows[i] || [];
      var nonEmpty = 0;
      for (var j = 0; j < r.length; j++) if (String(r[j] == null ? '' : r[j]).trim() !== '') nonEmpty++;
      if (nonEmpty >= 2) return i;
    }
    return 0;
  }

  function isTotalRow(row, idCol) {
    var re = /^(grand\s*)?totals?$|^sub\s*totals?$|^합계$|^총계$|^total\b/;
    for (var i = 0; i < Math.min(row.length, 3); i++) {
      var s = String(row[i] == null ? '' : row[i]).trim().toLowerCase();
      if (!re.test(s)) continue;
      // "Total Rewards Manager" in a job-title column is an employee, not a total line: when the ID column is known
      // and this row carries its own ID there, keep the row
      if (idCol != null && idCol >= 0 && idCol !== i) {
        var idv = String(row[idCol] == null ? '' : row[idCol]).trim().toLowerCase();
        if (idv !== '' && !re.test(idv)) return false;
      }
      return true;
    }
    return false;
  }

  /** Score & pick a column for every canonical field. */
  function autoMap(headers, opts) {
    opts = opts || {};
    var planYear = Number(opts.planYear) || 2026;
    var normalized = headers.map(normHeader);
    var lowered = headers.map(lowerTrim);
    var mapping = {};
    var used = {};

    // sensitive columns are never mapped to a data field
    var sensitiveCols = [];
    for (var c = 0; c < headers.length; c++) {
      if (isSsnHeader(headers[c])) sensitiveCols.push({ index: c, header: String(headers[c]).trim(), kind: 'ssn' });
      else if (isNameHeader(headers[c])) sensitiveCols.push({ index: c, header: String(headers[c]).trim(), kind: 'name' });
    }
    function isSensitive(c) { return sensitiveCols.some(function (s) { return s.index === c; }); }

    // pass 1: exact alias (longest alias first to stop "comp" grabbing "priorcomp")
    var pairs = [];
    FIELD_DEFS.forEach(function (f) {
      f.aliases.forEach(function (a) {
        var na = normHeader(a);
        pairs.push({ field: f.key, alias: na, len: na.length });
      });
    });
    pairs.sort(function (a, b) { return b.len - a.len; });
    pairs.forEach(function (p) {
      for (var c = 0; c < normalized.length; c++) {
        if (used[c] || isSensitive(c)) continue;
        if (mapping[p.field] !== undefined) continue;
        if (normalized[c] === p.alias) { mapping[p.field] = c; used[c] = true; }
      }
    });
    // pass 2: header contains the alias (longest first), only for fields still unmapped
    pairs.forEach(function (p) {
      if (p.len < 4) return;
      for (var c = 0; c < normalized.length; c++) {
        if (used[c] || isSensitive(c)) continue;
        if (mapping[p.field] !== undefined) continue;
        if (normalized[c].indexOf(p.alias) >= 0) { mapping[p.field] = c; used[c] = true; }
      }
    });
    // pass 3: year-stamped compensation columns ("2025 Compensation" → prior-year lookback; "2026 Compensation" → current)
    for (var yc = 0; yc < normalized.length; yc++) {
      if (used[yc] || isSensitive(yc)) continue;
      var ym = /^(19|20)(\d{2})(comp|compensation|wages|pay|salary|earnings)$/.exec(normalized[yc]);
      if (!ym) continue;
      var yr = 2000 + Number(ym[2]);
      if (yr === planYear) { if (mapping.comp === undefined) { mapping.comp = yc; used[yc] = true; } }
      else if (yr < planYear) { if (mapping.priorComp === undefined) { mapping.priorComp = yc; used[yc] = true; } }
      else if (mapping.comp === undefined) { mapping.comp = yc; used[yc] = true; }
    }
    return { mapping: mapping, sensitive: sensitiveCols };
  }

  /* ────────────────────────── table preparation (privacy) ────────────────────────── */
  /**
   * prepareTable(rawRows, opts) → {
   *   headers, rows, mapping, sensitive (dropped SSN/name columns), dobUsed,
   *   notes[] (total rows skipped, etc.), headerRowIndex
   * }
   * Name & SSN columns are dropped and replaced with nothing; DOB is converted to
   * an "__age" column and the DOB column is dropped.
   */
  function prepareTable(rawRows, opts) {
    opts = opts || {};
    var notes = [];
    rawRows = (rawRows || []).filter(function (r) { return r && r.length; });
    var hIdx = opts.headerRowIndex != null ? opts.headerRowIndex : findHeaderRow(rawRows);
    var headersRaw = (rawRows[hIdx] || []).map(function (h) { return String(h == null ? '' : h).trim(); });
    var dataRows = [];
    var skippedTotals = 0, skippedBlank = 0, skippedRepeat = 0, ragged = 0;
    var idColRaw = autoMap(headersRaw, { planYear: opts.planYear || 2026 }).mapping.id;

    for (var i = hIdx + 1; i < rawRows.length; i++) {
      var r = rawRows[i] || [];
      var nonEmpty = 0;
      for (var j = 0; j < r.length; j++) if (String(r[j] == null ? '' : r[j]).trim() !== '') nonEmpty++;
      if (nonEmpty === 0) { skippedBlank++; continue; }
      if (isTotalRow(r, idColRaw)) { skippedTotals++; continue; }
      // repeated header line in concatenated exports
      var sameHeader = 0;
      for (var k = 0; k < Math.min(headersRaw.length, r.length); k++) {
        if (normHeader(r[k]) && normHeader(r[k]) === normHeader(headersRaw[k])) sameHeader++;
      }
      if (sameHeader >= Math.max(3, Math.floor(headersRaw.length * 0.6))) { skippedRepeat++; continue; }
      if (r.length !== headersRaw.length) ragged++;
      dataRows.push(r);
    }
    if (skippedTotals) notes.push(skippedTotals + ' "Total" row(s) skipped');
    if (skippedRepeat) notes.push(skippedRepeat + ' repeated header row(s) skipped');
    if (skippedBlank) notes.push(skippedBlank + ' blank row(s) skipped');
    if (ragged) notes.push(ragged + ' row(s) had a different column count and were normalized');

    var auto = autoMap(headersRaw, { planYear: opts.planYear || 2026 });
    var mapping = opts.mapping ? Object.assign({}, auto.mapping, opts.mapping) : auto.mapping;
    var sensitive = auto.sensitive;

    // content check: a column whose cells look like 123-45-6789 (or ***-**-6789) is an SSN column whatever its header says,
    // including a column that was auto-mapped to a data field such as Employee ID
    var ssnShape = /^(\d{3}|[*xX#•]{3})[- ](\d{2}|[*xX#•]{2})[- ]\d{4}$/;
    for (var sc = 0; sc < headersRaw.length; sc++) {
      if (sensitive.some(function (s) { return s.index === sc; })) continue;
      var seen = 0, hits = 0;
      for (var sr = 0; sr < dataRows.length && sr < 200; sr++) {
        var cv = String(dataRows[sr][sc] == null ? '' : dataRows[sr][sc]).trim();
        if (cv === '') continue;
        seen++; if (ssnShape.test(cv)) hits++;
      }
      if (seen > 0 && hits / seen >= 0.6) {
        sensitive.push({ index: sc, header: headersRaw[sc] || ('Column ' + (sc + 1)), kind: 'ssn' });
        Object.keys(mapping).forEach(function (f) { if (mapping[f] === sc) delete mapping[f]; });
        notes.push('column "' + (headersRaw[sc] || ('Column ' + (sc + 1))) + '" holds SSN-shaped values and was discarded');
      }
    }

    // DOB column: use for age then drop
    var dobCol = -1;
    for (var d = 0; d < headersRaw.length; d++) {
      var nh = normHeader(headersRaw[d]);
      if (['dob', 'dateofbirth', 'birthdate', 'birthday', 'birth', 'dateofbirthmmddyyyy'].indexOf(nh) >= 0) { dobCol = d; break; }
    }
    var planYear = opts.planYear || 2026;
    var ages = dataRows.map(function (r) { return dobCol >= 0 ? ageFromDob(r[dobCol], planYear) : null; });
    var dobUsed = dobCol >= 0 ? headersRaw[dobCol] : null;

    // build kept column list: drop sensitive + dob
    var drop = {};
    sensitive.forEach(function (s) { drop[s.index] = true; });
    if (dobCol >= 0) drop[dobCol] = true;

    var keep = [];
    for (var c = 0; c < headersRaw.length; c++) if (!drop[c]) keep.push(c);
    var newIndex = {};
    keep.forEach(function (old, ni) { newIndex[old] = ni; });

    var headers = keep.map(function (c) { return headersRaw[c] || ('Column ' + (c + 1)); });
    var rows = dataRows.map(function (r) {
      return keep.map(function (c) { return (c < r.length ? r[c] : ''); });
    });

    // remap mapping to new indices
    var newMap = {};
    Object.keys(mapping).forEach(function (f) {
      var old = mapping[f];
      if (old != null && newIndex[old] !== undefined) newMap[f] = newIndex[old];
    });

    // append the computed age column when DOB was present and an age column wasn't mapped
    var ageIdx = null;
    if (dobCol >= 0) {
      ageIdx = headers.length;
      headers.push('Age (computed from DOB, DOB discarded)');
      for (var r2 = 0; r2 < rows.length; r2++) rows[r2].push(ages[r2] == null ? '' : ages[r2]);
      if (newMap.age === undefined) newMap.age = ageIdx;
    } else if (newMap.age === undefined) {
      // look for a column literally called age if autoMap missed it
      var ageAuto = autoMap(headersRaw, { planYear: planYear }).mapping.age;
      if (ageAuto != null && newIndex[ageAuto] !== undefined) newMap.age = newIndex[ageAuto];
    }

    return {
      headers: headers, rows: rows, mapping: newMap, sensitive: sensitive,
      dobUsed: dobUsed, dobDiscarded: dobCol >= 0, notes: notes,
      headerRowIndex: hIdx, sourceColumns: headersRaw.length
    };
  }

  /** Apply a (user-adjusted) mapping to a prepared table → normalized employee records. */
  function buildEmployees(table, mapping, planYear) {
    planYear = planYear || 2026;
    var m = mapping || table.mapping || {};
    function col(field) { var i = m[field]; return (i != null && i >= 0 && i < table.headers.length) ? i : -1; }
    var cId = col('id'), cAge = col('age'), cHours = col('hours'), cComp = col('comp'), cPrior = col('priorComp'),
      cPre = col('preTax'), cRoth = col('roth'), cCU = col('catchUp'), cMatch = col('match'), cNone = col('nonelective'),
      cAT = col('afterTax'), cOwn = col('ownership'), cOff = col('officer'), cClass = col('classification'),
      cElig = col('eligible'), cHire = col('hireDate'), cTerm = col('terminationDate'),
      cRelTo = col('relatedTo'), cRel = col('relationship'), cBal = col('balance');

    var employees = [];
    var rows = table.rows || [];
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      var bad = [];
      function txt(c) { return c >= 0 ? cellToText(r[c]) : ''; }
      function cents(c, dflt) { if (c < 0) return dflt; if (isUnreadableAmount(r[c])) bad.push(table.headers[c]); var v = toCents(r[c]); return v == null ? dflt : v; }
      function optCents(c) { if (c < 0) return null; if (isUnreadableAmount(r[c])) bad.push(table.headers[c]); return toCents(r[c]); }
      function intv(c) { if (c < 0) return null; var n = parseAmount(r[c]); return n == null ? null : Math.round(n); }

      var id = txt(cId) || ('Row ' + (i + 2));
      var comp = cents(cComp, 0);
      var prior = optCents(cPrior);
      var age = intv(cAge);
      if (age != null && (age < 14 || age > 100)) age = null;
      var emp = {
        id: id,
        age: age,
        hours: intv(cHours),
        compCents: comp,
        priorCompCents: prior,
        preTaxCents: cents(cPre, 0),
        rothCents: cents(cRoth, 0),
        catchUpCents: cents(cCU, 0),
        matchCents: cents(cMatch, 0),
        nonelectiveCents: cents(cNone, 0),
        afterTaxCents: cents(cAT, 0),
        ownershipPct: (function () { var v = parsePercent(cOwn >= 0 ? r[cOwn] : null); return v == null ? 0 : v; })(),
        officer: parseYesNo(cOff >= 0 ? r[cOff] : '') === true,
        classification: txt(cClass),
        eligibleOverride: (function () { var y = parseYesNo(cElig >= 0 ? r[cElig] : ''); return y === null ? null : (y ? 'Y' : 'N'); })(),
        hireDate: txt(cHire),
        terminationDate: txt(cTerm),
        relatedTo: txt(cRelTo),
        relationship: txt(cRel),
        balanceCents: optCents(cBal),
        negatives: false
      };
      emp.unreadable = bad; // headers of amount cells that were not blank yet could not be read as a number
      if (emp.compCents < 0 || emp.preTaxCents < 0 || emp.rothCents < 0 || emp.catchUpCents < 0 || emp.matchCents < 0 || emp.nonelectiveCents < 0 || emp.afterTaxCents < 0) emp.negatives = true;
      employees.push(emp);
    }
    return employees;
  }

  /** Convert one parsed sheet (array of arrays) to a prepared table. */
  function tableFromRows(rows, opts) {
    return prepareTable(rows, opts || {});
  }

  /** Read a File/ArrayBuffer → array of tables (one per sheet). Browser helper. */
  function tablesFromBuffer(buffer, fileName, opts) {
    opts = opts || {};
    var name = String(fileName || '').toLowerCase();
    if (/\.(xlsx|xlsm|xlsb|xls)$/.test(name)) {
      var sheets = workbookToSheets(buffer);
      return sheets.map(function (s) {
        var t = prepareTable(s.rows, opts);
        t.sheetName = s.name;
        return t;
      }).filter(function (t) { return t.rows.length > 0; });
    }
    var text = typeof buffer === 'string' ? buffer : new TextDecoder('utf-8').decode(new Uint8Array(buffer));
    var parsed = parseDelimited(text);
    var t = prepareTable(parsed.rows, opts);
    t.sheetName = '';
    return [t];
  }

  /** Merge several prepared tables (multi-file census) by header name where possible. */
  function mergeTables(tables) {
    if (tables.length === 1) return tables[0];
    // merge by union of headers
    var headers = [];
    tables.forEach(function (t) { t.headers.forEach(function (h) { if (headers.indexOf(h) < 0) headers.push(h); }); });
    var rows = [];
    tables.forEach(function (t) {
      t.rows.forEach(function (r) {
        var out = headers.map(function () { return ''; });
        t.headers.forEach(function (h, i) { out[headers.indexOf(h)] = r[i]; });
        rows.push(out);
      });
    });
    var first = tables[0];
    return { headers: headers, rows: rows, mapping: first.mapping, sensitive: first.sensitive, dobUsed: first.dobUsed, dobDiscarded: first.dobDiscarded, notes: first.notes, headerRowIndex: 0 };
  }

  return {
    FIELD_DEFS: FIELD_DEFS,
    parseDelimited: parseDelimited,
    workbookToSheets: workbookToSheets,
    prepareTable: prepareTable,
    tableFromRows: tableFromRows,
    tablesFromBuffer: tablesFromBuffer,
    mergeTables: mergeTables,
    autoMap: autoMap,
    buildEmployees: buildEmployees,
    toCents: toCents,
    parseAmount: parseAmount,
    parseDateValue: parseDateValue,
    ageFromDob: ageFromDob,
    parseYesNo: parseYesNo,
    isNameHeader: isNameHeader,
    isSsnHeader: isSsnHeader,
    normHeader: normHeader
  };
});
