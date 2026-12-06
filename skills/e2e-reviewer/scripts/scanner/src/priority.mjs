// SPDX-License-Identifier: Apache-2.0
// Weights from triage-ranker/weights.json, documented in triage-ranker/REPORT.txt (POOL AUDIT, 2026-11-27).
// The top 20% held about 84% of confirmed critical cases in one sweep; dev true-vs-false AUC was near random.
// Ordering only: never filter or infer a verdict from this score.
import path from 'node:path';
const CRIT = {
  auth: /auth|login|log-?in|logout|sign.?(in|out)\b|password|2fa|mfa|otp|totp|sso|saml|oidc|oauth|session|webauthn|passkey|credential/i,
  authz: /permission|\broles?\b|rbac|acl|admin|forbid|unauthori|tenant|isolat|access|privilege|\bowner|member|invite/i,
  money: /billing|payment|checkout|\bcart\b|order|invoice|subscri|stripe|refund|charge|pric|wallet|transfer|transaction|bank|coupon|discount|\btax|mandate|3ds|escrow/i,
  deletion: /delete|destroy|purge|trash|\bremov|data.?loss/i,
  security: /security|privacy|private|api.?key|secret|encrypt|token|leak|csrf|xss|saniti/i,
  signup: /sign.?up|regist|onboard|verif|recover|reset/i,
};
const TEST_TITLE = /(?:\btest|\bit|\bspecify|\bThen|\bWhen|\bGiven|\bstep|\bScenario)(?:\.\w+)*\(\s*(['"`])(.+?)\1/;
const DESC_TITLE = /\b(?:describe|context|suite|Feature)(?:\.\w+)*\(\s*(['"`])(.+?)\1/;
const HOOK = /\b(?:beforeEach|beforeAll|afterEach|afterAll|before|after)\s*\(/;

const WEIGHTS = {
  "intercept": -4.5609,
  "weights": {
    "s_5a": 0.8768,
    "s_5a_conf": 0.4636,
    "s_3": 0.7442,
    "s_3b": 2.4584,
    "s_4a": -0.2306,
    "s_4f": 0.4549,
    "s_7": 0.2433,
    "s_8": -0.2746,
    "s_confirmed": 0.4471,
    "s_other": 0.0,
    "e_cond_expect": 0.3441,
    "e_unused_expr": -1.132,
    "e_unused_locators": -0.3911,
    "e_no_empty": -0.5438,
    "e_unused_caught": -0.2679,
    "e_valid_expect": -0.1438,
    "e_missing_await": -0.2345,
    "e_other": 0.0,
    "agree_scanner_eslint": -0.0336,
    "fk_spec": 0.2643,
    "fk_setup": -0.2482,
    "fk_helper": -0.3333,
    "fk_pageobject": -0.3106,
    "fk_fixture": -0.4141,
    "fk_support": 1.7135,
    "fk_other": -0.6715,
    "inc_file": -0.0073,
    "inc_near": -0.6222,
    "in_hook": -0.7619,
    "crit_title": 1.7975,
    "crit_path": 0.9183,
    "crit_auth": 0.4079,
    "crit_authz": -0.1832,
    "crit_money": -0.274,
    "crit_deletion": 0.9456,
    "crit_security": 0.0006,
    "crit_signup": -0.4739,
    "gate_none": 0.2764,
    "gate_ui_probe": 0.8306,
    "gate_catch_value": 0.2433,
    "gate_env": -0.5681,
    "gate_response": 0.4163,
    "body_expect": 0.1891,
    "else_assert": -0.1226,
    "skip_near": 0.102,
    "catch_empty": -0.0801,
    "catch_value": -0.9925,
    "catch_expect": 0.6397,
    "catch_wait": 0.4062,
    "cleanup_near": -0.524,
    "vacuous_matcher": -0.0584,
    "assert_url": 0.6858,
    "assert_status": 0.214,
    "cypress": -0.1155,
    "log_same_shape_file": -0.5779,
    "log_in_file": 0.2432,
    "log_in_repo": -0.4169
  },
  "hand_weights": {
    "sev_p1": -1.0,
    "sev_p2": -2.0
  }
};

export function fileKind(file) {
  const f = file.replace(/\\/g, '/').toLowerCase();
  const base = f.split('/').pop();
  if (/\.setup\.|global-?setup|global-?teardown/.test(base)) return 'setup';
  if (/\.(spec|test|cy|e2e)\.[cm]?[jt]sx?$/.test(base)) return 'spec';
  if (/(^|\/)fixtures?\//.test(f) || /fixture/.test(base)) return 'fixture';
  if (/(^|\/)(pages?|page-?objects?|pom|po)\//.test(f) || /\.po\.|page\.[cm]?[jt]sx?$/.test(base)) return 'pageobject';
  if (/(^|\/)support\//.test(f)) return 'support';
  if (/(^|\/)(helpers?|utils?|lib|common|shared|steps?)\//.test(f) || /helper|util/.test(base)) return 'helper';
  return 'other';
}

function ruleFeatures(rules, sev) {
  const f = {};
  const has = (re) => rules.some((r) => re.test(r));
  f.s_5a = +has(/^scanner:#5a:/);
  f.s_5a_conf = +has(/^scanner:#5a:confirmed/);
  f.s_3 = +has(/^scanner:#3:/);
  f.s_3b = +has(/^scanner:#3b:/);
  f.s_4a = +has(/^scanner:#4a:/);
  f.s_4f = +has(/^scanner:#4f:/);
  f.s_7 = +has(/^scanner:#7:/);
  f.s_8 = +has(/^scanner:#8[a-z]?:/);
  f.s_confirmed = +has(/^scanner:.*:confirmed/);
  f.s_other = +(rules.some((r) => r.startsWith('scanner:')) && !(f.s_5a || f.s_3 || f.s_3b || f.s_4a || f.s_4f || f.s_7 || f.s_8));
  f.e_cond_expect = +has(/^eslint\w*:(playwright|jest)\/no-conditional-expect$/);
  f.e_unused_expr = +has(/no-unused-expressions$/);
  f.e_unused_locators = +has(/no-unused-locators$/);
  f.e_no_empty = +has(/^eslint\w*:no-empty$/);
  f.e_unused_caught = +has(/^eslint\w*:unused-caught$/);
  f.e_valid_expect = +has(/valid-expect(-in-promise)?$/);
  f.e_missing_await = +has(/missing-playwright-await$/);
  const es = rules.filter((r) => r.startsWith('eslint'));
  f.e_other = +(es.length > 0 && !(f.e_cond_expect || f.e_unused_expr || f.e_unused_locators || f.e_no_empty ||
    f.e_unused_caught || f.e_valid_expect || f.e_missing_await));
  f.agree_scanner_eslint = +(es.length > 0 && rules.some((r) => r.startsWith('scanner:')));
  f.sev_p1 = +(sev === 'P1');
  f.sev_p2 = +(sev === 'P2');
  return f;
}

function contextFeatures(L, line, file) {
  const f = {};
  const i0 = line - 1;
  const get = (a, b) => L.slice(Math.max(0, a), Math.min(L.length, b)).join('\n');
  // enclosing titles by indentation ancestry: walk up and keep only lines indented less than everything below them
  // (the enclosing test/describe/hook openers in formatted code); test title within 150 lines, describes any distance
  let testTitle = '', testAt = -1, hookAt = -1;
  const descs = [];
  const ind = (s) => s.match(/^\s*/)[0].replace(/\t/g, '  ').length;
  let minInd = Infinity;
  for (let i = i0; i >= 0; i--) {
    const s = L[i];
    if (!s || !s.trim()) continue;
    const k = ind(s);
    if (i !== i0 && k >= minInd) continue;
    minInd = k;
    if (testAt < 0 && i0 - i <= 150) { const m = TEST_TITLE.exec(s); if (m) { testTitle = m[2]; testAt = i; } }
    if (hookAt < 0 && i0 - i <= 150 && HOOK.test(s)) hookAt = i;
    const d = DESC_TITLE.exec(s); if (d) descs.push(d[2]);
  }
  f.in_hook = +(hookAt >= 0 && hookAt > testAt);
  const titleText = [testTitle, ...descs].join(' | ');
  f.crit_title = +Object.values(CRIT).some((re) => re.test(titleText));
  f.crit_path = +Object.values(CRIT).some((re) => re.test(file));
  for (const [k, re] of Object.entries(CRIT)) f['crit_' + k] = +(re.test(titleText) || re.test(file));
  // gating `if` at or above the hit (<=8 lines)
  let gate = null;
  for (let i = i0; i >= Math.max(0, i0 - 8); i--) {
    if (/\bif\s*\(/.test(L[i])) { gate = L[i] + ' ' + (L[i + 1] ?? ''); break; }
  }
  f.gate_none = +(gate === null);
  const g = gate ?? '';
  f.gate_ui_probe = +/isVisible|isHidden|isEnabled|isDisabled|isChecked|isEditable|\.count\(\)|textContent|innerText|getAttribute|\.length\b|\$el|\.find\(/.test(g);
  f.gate_catch_value = +/\.catch\(\s*(\(\s*\w*\s*\)|\w+)\s*=>\s*(false|null|undefined|\[\]|\{\}|''|""|0)\s*\)/.test(g);
  f.gate_env = +/process\.env|browserName|isMobile|test\.info|testInfo|project\.name|Cypress\.env|viewport|\bCI\b|platform|headless|isLocal|baseURL/.test(g);
  f.gate_response = +/\.ok\(\)|status|response|\bres\.|\bresp\b|body|json|\bdata\.|result/.test(g);
  const body = get(i0, i0 + 12);
  f.body_expect = +/expect\(|\.should\(|assert/.test(body);
  // else branch with its own assertion/throw/fail = the false branch is an asserted outcome
  const after = L.slice(i0, Math.min(L.length, i0 + 25));
  let elseAssert = 0;
  for (let k = 0; k < after.length; k++) {
    if (/\belse\b/.test(after[k])) {
      if (/expect\(|\.should\(|throw |fail\(|assert|toBe|test\.skip|\.skip\(/.test(after.slice(k, k + 5).join('\n'))) elseAssert = 1;
      break;
    }
  }
  f.else_assert = elseAssert;
  f.skip_near = +/test\.skip|test\.fixme|this\.skip|it\.skip|\.skip\(\)/.test(get(i0 - 8, i0 + 8));
  const h2 = get(i0, i0 + 2);
  f.catch_empty = +/\.catch\(\s*(\(\s*\w*\s*\)|\w+)\s*=>\s*\{\s*\}\s*\)|catch\s*(\(\s*\w*\s*\))?\s*\{\s*\}|\.catch\(\s*\(\)\s*=>\s*(undefined|void 0)\s*\)/.test(h2);
  f.catch_value = +/\.catch\(\s*(\(\s*\w*\s*\)|\w+)\s*=>\s*(false|null|true|\[\]|\{\}|''|""|0|-1)\s*\)/.test(h2);
  const near3 = get(i0 - 3, i0 + 1);
  f.catch_expect = +(/catch/.test(h2) && /expect\(|\.should\(/.test(near3));
  f.catch_wait = +(/catch/.test(h2) && /waitFor|waitForURL|waitForResponse|waitForSelector|waitForLoadState|toBeVisible/.test(near3));
  f.cleanup_near = +/cleanup|clean up|teardown|\.close\(|dispose|unroute|unlink|\bkill\b|afterEach|afterAll|finally|clearCookies|removeItem|\brm\(/i.test(get(i0 - 4, i0 + 2));
  f.vacuous_matcher = +/expect\([^)]*(page|locator|getBy|\$\(|cy\.)[^)]*\)\.(toBeTruthy|toBeDefined|not\.toBeNull|not\.toBeUndefined)\(/.test(get(i0 - 1, i0 + 2));
  f.assert_url = +/toHaveURL|\.url\(\)|location|pathname/.test(body);
  f.assert_status = +/status\(\)|\.status\b|toBe\((2|4|5)\d\d\)|toEqual\((2|4|5)\d\d\)|statusCode/.test(body);
  return f;
}


// Input is the scanner's retained findings and its already-pinned source bytes.
// This transform never reads paths, adds candidates, or affects accounting.
export function prioritizeFindings(findings, sources, diagnostics = [], { root } = {}) {
  const inFile = new Map(), shape = new Map(), gaps = new Map();
  const family = finding => finding.origin === 'eslint' && finding.ruleId ? finding.ruleId : finding.patternId;
  for (const finding of findings) {
    inFile.set(finding.file, (inFile.get(finding.file) ?? 0) + 1);
    const key = finding.file + '\0' + family(finding);
    shape.set(key, (shape.get(key) ?? 0) + 1);
  }
  for (const item of diagnostics) if (typeof item.file === 'string') {
    if (!gaps.has(item.file)) gaps.set(item.file, []);
    gaps.get(item.file).push(item.line);
  }
  const ranked = findings.map((finding, index) => {
    const lines = sources.get(finding.file)?.toString('utf8').split('\n') ?? [];
    const rules = finding.origin === 'eslint' && finding.ruleId ?
      [`eslintC:${finding.ruleId}`] : [`scanner:${finding.patternId}:${finding.disposition}`];
    const features = ruleFeatures(rules, finding.severity);
    // Host checkout directories are not test context. The prototype scored
    // project-relative paths; retain canonical paths only for source identity.
    const featurePath = root ? path.relative(root, finding.file) : path.basename(finding.file);
    const kind = fileKind(featurePath);
    for (const key of ['spec', 'setup', 'helper', 'pageobject', 'fixture', 'support', 'other'])
      features['fk_' + key] = +(kind === key);
    const nearby = gaps.get(finding.file) ?? [];
    features.inc_file = +(nearby.length > 0);
    features.inc_near = +nearby.some(line => Number.isSafeInteger(line) && Math.abs(line - finding.line) <= 5);
    Object.assign(features, contextFeatures(lines, finding.line, featurePath));
    features.cypress = +/\bcy\.|Cypress\./.test(lines.join('\n'));
    features.log_same_shape_file = Math.log1p(shape.get(finding.file + '\0' + family(finding)) - 1);
    features.log_in_file = Math.log1p(inFile.get(finding.file) - 1);
    features.log_in_repo = Math.log1p(findings.length - 1);
    let logit = WEIGHTS.intercept;
    for (const [key, weight] of Object.entries(WEIGHTS.weights)) logit += weight * (features[key] ?? 0);
    for (const [key, weight] of Object.entries(WEIGHTS.hand_weights)) logit += weight * (features[key] ?? 0);
    const priority = Math.round(10000 / (1 + Math.exp(-logit))) / 10000;
    return { finding, index, logit, priority };
  });
  ranked.sort((a, b) => b.logit - a.logit || a.finding.file.localeCompare(b.finding.file) ||
    a.finding.line - b.finding.line || a.index - b.index);
  const byIndex = new Array(findings.length);
  ranked.forEach(({index, priority}, rank) => { byIndex[index] = { priority, priorityRank: rank + 1 }; });
  return findings.map((finding, index) => ({ ...finding, ...byIndex[index] }));
}
