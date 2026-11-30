# SPDX-License-Identifier: Apache-2.0
"""Executable rotten-green fixtures for scripts/rotten-green/match.mjs.

Each case is a tiny Playwright project against the shared counter app
(scripts/evals/fixtures/playwright/app/index.html: a status "Count: 0", an
"Increment" button, no banner, no alert, no list). Specs live here as strings,
not as files, so the repository self-scan never sees these deliberate smells.

kind:
  tp  the flagged assertion silently does not run or its failure is swallowed
      in a PASSING test (proven silent pass expected)
  fp  the same static shape, but the flagged assertion does run and pass
  nc  no passing test reaches the flagged code (not-covered expected)
  edge  flip-soundness probes (soft, poll, vacuous negation, toPass); excluded from the
        tp/fp/nc accuracy and scored only on their own flip expectation

expect[*].at is a unique substring on the line the scanner must flag.
classification is the expected result with V8 coverage; without_v8 (when
present) is the expected result from the reporter alone.
"""

HEADER = 'import { expect, test } from "@playwright/test";\n'

COUNTER_PAGE = '''import { expect } from "@playwright/test";

export class CounterPage {
  constructor(page, { strict = false } = {}) {
    this.page = page;
    this.strict = strict;
    this.status = page.getByRole("status");
  }

  async open() {
    await this.page.goto("/");
  }

  async increment() {
    await this.page.getByRole("button", { name: "Increment" }).click();
  }

  async verifyCount(count) {
    if (this.strict) {
      await expect(this.status).toHaveText(`Count: ${count}`);
    }
  }
}
'''

GATED_AFTER_STEP_PAGE = '''import { expect } from "@playwright/test";

export class CounterPage {
  constructor(page) {
    this.page = page;
  }

  async verifyRegion(role, text) {
    await this.page.getByRole("heading", { name: "Counter" }).waitFor();
    const region = this.page.getByRole(role);
    if (await region.isVisible()) {
      await expect(region).toHaveText(text);
    }
  }
}
'''

HELPER = '''import { expect } from "@playwright/test";

export async function expectCount(page, count, check) {
  await page.getByRole("status").scrollIntoViewIfNeeded();
  if (check) await expect(page.getByRole("status")).toHaveText(`Count: ${count}`);
}
'''

SWALLOW_PAGE = '''import { expect } from "@playwright/test";

export class CounterPage {
  constructor(page) {
    this.page = page;
  }

  async expectStatus(text) {
    await expect(this.page.getByRole("status")).toHaveText(text, { timeout: 500 }).catch(() => {});
  }
}
'''

TRY_PAGE = '''import { expect } from "@playwright/test";

export class CounterPage {
  constructor(page) {
    this.page = page;
  }

  async confirmStatus(text) {
    try {
      await expect(this.page.getByRole("status")).toHaveText(text, { timeout: 500 });
    } catch {}
  }
}
'''

TS_PAGE = '''import { expect, type Locator, type Page } from "@playwright/test";

type Options = { strict?: boolean };

export class CounterPage {
  private readonly status: Locator;
  private readonly strict: boolean;

  constructor(private readonly page: Page, { strict = false }: Options = {}) {
    this.status = page.getByRole("status");
    this.strict = strict;
  }

  async increment(): Promise<void> {
    await this.page.getByRole("button", { name: "Increment" }).click();
  }

  async verifyCount(count: number): Promise<void> {
    await this.status.waitFor();
    if (this.strict) {
      await expect(this.status as Locator).toHaveText(`Count: ${count}` as string);
    }
  }
}
'''

TS_SPEC = '''import { test } from "@playwright/test";
import { CounterPage } from "../pages/counter";

test("counter works", async ({ page }) => {
  const counter = new CounterPage(page, { strict: STRICT });
  await page.goto("/");
  await counter.increment();
  await counter.verifyCount(1);
});
'''


def spec(body: str, title: str = "counter works") -> str:
    return f'{HEADER}\ntest("{title}", async ({{ page }}) => {{\n{body}}});\n'


def pom_spec(body: str, module: str = "../pages/counter.mjs", name: str = "CounterPage") -> str:
    return (f'{HEADER}import {{ {name} }} from "{module}";\n\n'
            f'test("counter works", async ({{ page }}) => {{\n{body}}});\n')


NEVER = "never-executed-in-passing-run"
SWALLOWED = "executed-failed-in-passing-run"
EXECUTED = "executed"
NOT_COVERED = "not-covered"

SPEC_GATE = '''  await page.goto("/");
  const region = page.getByRole("{role}");
  if (await region.isVisible()) {{
    await expect(region).toHaveText("{text}");
  }}
'''

MULTI_LINE = '''  await page.goto("/");
  const region = page.getByRole("{role}");
  if (await region.isVisible()) await expect(region).toHaveText("{text}"); await expect(page.getByRole("heading")).toBeVisible();
'''

LOOP = '''  await page.goto("/");
  for (const item of await page.getByRole("{role}").all()) {{
    if (await item.isVisible()) await expect(item).toHaveText("{text}");
  }}
'''

ENV_GATE = '''  await page.goto("/");
  await page.getByRole("button", { name: "Increment" }).click();
  if (process.env.FULL_CHECKS === "1") {
    await expect(page.getByRole("status")).toHaveText("Count: 1");
  }
'''

TRY_SPEC = '''  await page.goto("/");
  try {{
    await page.getByRole("button", {{ name: "{button}" }}).click({{ timeout: 500 }});
    await expect(page.getByRole("status")).toHaveText("{text}");
  }} catch {{}}
'''

TRY_EXPECT = '''  await page.goto("/");
  try {{
    await expect(page.getByRole("status")).toHaveText("{text}", {{ timeout: 500 }});
  }} catch {{}}
'''

THEN_CATCH = '''  await page.goto("/");
  await page.getByRole("button", {{ name: "{button}" }}).click({{ timeout: 500 }}).then(() => expect(page.getByRole("status")).toHaveText("{text}")).catch(() => {{}});
'''

TWO_TESTS = f'''{HEADER}import {{ CounterPage }} from "../pages/counter.mjs";

test("increments with the status region", async ({{ page }}) => {{
  const counter = new CounterPage(page);
  await page.goto("/");
  await page.getByRole("button", {{ name: "Increment" }}).click();
  await counter.verifyRegion("status", "Count: 1");
}});

test("increments with the alert region", async ({{ page }}) => {{
  const counter = new CounterPage(page);
  await page.goto("/");
  await page.getByRole("button", {{ name: "Increment" }}).click();
  await counter.verifyRegion("SECOND_ROLE", "Count: 1");
}});
'''

CASES = [
    # ------------------------------------------------------------- true positives
    {"id": "tp01-spec-visibility-gate", "kind": "tp",
     "files": {"tests/a.spec.mjs": spec(SPEC_GATE.format(role="banner", text="Welcome"))},
     "expect": [{"patternId": "#5a", "file": "tests/a.spec.mjs", "at": "if (await region.isVisible())",
                 "classification": NEVER}]},
    {"id": "tp02-pom-constructor-flag", "kind": "tp",
     "files": {"pages/counter.mjs": COUNTER_PAGE,
               "tests/a.spec.mjs": pom_spec("  const counter = new CounterPage(page);\n  await counter.open();\n"
                                            "  await counter.increment();\n  await counter.verifyCount(1);\n")},
     "expect": [{"patternId": "#5a", "file": "pages/counter.mjs", "at": "if (this.strict)",
                 "classification": NEVER, "without_v8": NOT_COVERED}]},
    {"id": "tp03-pom-gate-after-step", "kind": "tp",
     "files": {"pages/counter.mjs": GATED_AFTER_STEP_PAGE,
               "tests/a.spec.mjs": pom_spec("  const counter = new CounterPage(page);\n  await page.goto(\"/\");\n"
                                            "  await page.getByRole(\"button\", { name: \"Increment\" }).click();\n"
                                            "  await counter.verifyRegion(\"alert\", \"Count: 1\");\n")},
     "expect": [{"patternId": "#5a", "file": "pages/counter.mjs", "at": "if (await region.isVisible())",
                 "classification": NEVER}]},
    {"id": "tp04-helper-option-gate", "kind": "tp",
     "files": {"helpers/assert.mjs": HELPER,
               "tests/a.spec.mjs": pom_spec("  await page.goto(\"/\");\n  await page.getByRole(\"button\", { name: \"Increment\" }).click();\n"
                                            "  await expectCount(page, 1, false);\n", module="../helpers/assert.mjs", name="expectCount")},
     "expect": [{"patternId": "#5a", "file": "helpers/assert.mjs", "at": "if (check)",
                 "classification": NEVER}]},
    {"id": "tp05-env-gate", "kind": "tp",
     "files": {"tests/a.spec.mjs": spec(ENV_GATE)},
     "expect": [{"patternId": "#5a", "file": "tests/a.spec.mjs", "at": "if (process.env.FULL_CHECKS",
                 "classification": NEVER}]},
    {"id": "tp06-multi-assertion-line", "kind": "tp",
     "files": {"tests/a.spec.mjs": spec(MULTI_LINE.format(role="alert", text="Saved"))},
     "expect": [{"patternId": "#5a", "file": "tests/a.spec.mjs", "at": "if (await region.isVisible())",
                 "classification": NEVER}]},
    {"id": "tp07-loop-over-empty-collection", "kind": "tp",
     "files": {"tests/a.spec.mjs": spec(LOOP.format(role="listitem", text="item"))},
     "expect": [{"patternId": "#5a", "file": "tests/a.spec.mjs", "at": "if (await item.isVisible())",
                 "classification": NEVER}]},
    {"id": "tp08-try-action-fails-first", "kind": "tp",
     "files": {"tests/a.spec.mjs": spec(TRY_SPEC.format(button="Save", text="Count: 1"))},
     "expect": [{"patternId": "#3", "file": "tests/a.spec.mjs", "at": "} catch {}",
                 "classification": SWALLOWED}]},
    {"id": "tp09-try-expect-fails", "kind": "tp",
     "files": {"tests/a.spec.mjs": spec(TRY_EXPECT.format(text="Count: 5"))},
     "expect": [{"patternId": "#3", "file": "tests/a.spec.mjs", "at": "} catch {}",
                 "classification": SWALLOWED}]},
    {"id": "tp10-pom-catch-swallow", "kind": "tp",
     "files": {"pages/counter.mjs": SWALLOW_PAGE,
               "tests/a.spec.mjs": pom_spec("  const counter = new CounterPage(page);\n  await page.goto(\"/\");\n"
                                            "  await counter.expectStatus(\"Count: 7\");\n")},
     "expect": [{"patternId": "#3", "file": "pages/counter.mjs", "at": ".catch(() => {})",
                 "classification": SWALLOWED}]},
    {"id": "tp11-pom-try-empty-catch", "kind": "tp",
     "files": {"pages/counter.mjs": TRY_PAGE,
               "tests/a.spec.mjs": pom_spec("  const counter = new CounterPage(page);\n  await page.goto(\"/\");\n"
                                            "  await counter.confirmStatus(\"Count: 9\");\n")},
     "expect": [{"patternId": "#3", "file": "pages/counter.mjs", "at": "} catch {}",
                 "classification": SWALLOWED}]},
    {"id": "tp12-then-catch-chain", "kind": "tp",
     "files": {"tests/a.spec.mjs": spec(THEN_CATCH.format(button="Save", text="Count: 1"))},
     "expect": [{"patternId": "#3", "file": "tests/a.spec.mjs", "at": ".catch(() => {})",
                 "classification": SWALLOWED}]},
    {"id": "tp13-shared-helper-one-test-skips", "kind": "tp",
     "files": {"pages/counter.mjs": GATED_AFTER_STEP_PAGE, "tests/a.spec.mjs": TWO_TESTS.replace("SECOND_ROLE", "alert")},
     "expect": [{"patternId": "#5a", "file": "pages/counter.mjs", "at": "if (await region.isVisible())",
                 "classification": NEVER}]},
    {"id": "tp14-typescript-pom-flag", "kind": "tp",
     "files": {"pages/counter.ts": TS_PAGE, "tests/a.spec.ts": TS_SPEC.replace("STRICT", "false")},
     "expect": [{"patternId": "#5a", "file": "pages/counter.ts", "at": "if (this.strict)",
                 "classification": NEVER}]},
    # ------------------------------------------------------------- FP guards
    {"id": "fp01-spec-visibility-gate", "kind": "fp",
     "files": {"tests/a.spec.mjs": spec(SPEC_GATE.format(role="status", text="Count: 0"))},
     "expect": [{"patternId": "#5a", "file": "tests/a.spec.mjs", "at": "if (await region.isVisible())",
                 "classification": EXECUTED}]},
    {"id": "fp02-pom-constructor-flag", "kind": "fp",
     "files": {"pages/counter.mjs": COUNTER_PAGE,
               "tests/a.spec.mjs": pom_spec("  const counter = new CounterPage(page, { strict: true });\n  await counter.open();\n"
                                            "  await counter.increment();\n  await counter.verifyCount(1);\n")},
     "expect": [{"patternId": "#5a", "file": "pages/counter.mjs", "at": "if (this.strict)",
                 "classification": EXECUTED}]},
    {"id": "fp03-pom-gate-after-step", "kind": "fp",
     "files": {"pages/counter.mjs": GATED_AFTER_STEP_PAGE,
               "tests/a.spec.mjs": pom_spec("  const counter = new CounterPage(page);\n  await page.goto(\"/\");\n"
                                            "  await page.getByRole(\"button\", { name: \"Increment\" }).click();\n"
                                            "  await counter.verifyRegion(\"status\", \"Count: 1\");\n")},
     "expect": [{"patternId": "#5a", "file": "pages/counter.mjs", "at": "if (await region.isVisible())",
                 "classification": EXECUTED}]},
    {"id": "fp04-helper-option-gate", "kind": "fp",
     "files": {"helpers/assert.mjs": HELPER,
               "tests/a.spec.mjs": pom_spec("  await page.goto(\"/\");\n  await page.getByRole(\"button\", { name: \"Increment\" }).click();\n"
                                            "  await expectCount(page, 1, true);\n", module="../helpers/assert.mjs", name="expectCount")},
     "expect": [{"patternId": "#5a", "file": "helpers/assert.mjs", "at": "if (check)",
                 "classification": EXECUTED}]},
    {"id": "fp05-env-gate", "kind": "fp", "env": {"FULL_CHECKS": "1"},
     "files": {"tests/a.spec.mjs": spec(ENV_GATE)},
     "expect": [{"patternId": "#5a", "file": "tests/a.spec.mjs", "at": "if (process.env.FULL_CHECKS",
                 "classification": EXECUTED}]},
    {"id": "fp06-multi-assertion-line", "kind": "fp",
     "files": {"tests/a.spec.mjs": spec(MULTI_LINE.format(role="status", text="Count: 0"))},
     "expect": [{"patternId": "#5a", "file": "tests/a.spec.mjs", "at": "if (await region.isVisible())",
                 "classification": EXECUTED}]},
    {"id": "fp07-loop-over-real-collection", "kind": "fp",
     "files": {"tests/a.spec.mjs": spec(LOOP.format(role="button", text="Increment"))},
     "expect": [{"patternId": "#5a", "file": "tests/a.spec.mjs", "at": "if (await item.isVisible())",
                 "classification": EXECUTED}]},
    {"id": "fp08-try-action-succeeds", "kind": "fp",
     "files": {"tests/a.spec.mjs": spec(TRY_SPEC.format(button="Increment", text="Count: 1"))},
     "expect": [{"patternId": "#3", "file": "tests/a.spec.mjs", "at": "} catch {}",
                 "classification": EXECUTED}]},
    {"id": "fp09-try-expect-passes", "kind": "fp",
     "files": {"tests/a.spec.mjs": spec(TRY_EXPECT.format(text="Count: 0"))},
     "expect": [{"patternId": "#3", "file": "tests/a.spec.mjs", "at": "} catch {}",
                 "classification": EXECUTED}]},
    {"id": "fp10-pom-catch-passes", "kind": "fp",
     "files": {"pages/counter.mjs": SWALLOW_PAGE,
               "tests/a.spec.mjs": pom_spec("  const counter = new CounterPage(page);\n  await page.goto(\"/\");\n"
                                            "  await counter.expectStatus(\"Count: 0\");\n")},
     "expect": [{"patternId": "#3", "file": "pages/counter.mjs", "at": ".catch(() => {})",
                 "classification": EXECUTED}]},
    {"id": "fp11-pom-try-empty-catch-passes", "kind": "fp",
     "files": {"pages/counter.mjs": TRY_PAGE,
               "tests/a.spec.mjs": pom_spec("  const counter = new CounterPage(page);\n  await page.goto(\"/\");\n"
                                            "  await counter.confirmStatus(\"Count: 0\");\n")},
     "expect": [{"patternId": "#3", "file": "pages/counter.mjs", "at": "} catch {}",
                 "classification": EXECUTED}]},
    {"id": "fp12-then-catch-chain-passes", "kind": "fp",
     "files": {"tests/a.spec.mjs": spec(THEN_CATCH.format(button="Increment", text="Count: 1"))},
     "expect": [{"patternId": "#3", "file": "tests/a.spec.mjs", "at": ".catch(() => {})",
                 "classification": EXECUTED}]},
    {"id": "fp13-shared-helper-both-tests-assert", "kind": "fp",
     "files": {"pages/counter.mjs": GATED_AFTER_STEP_PAGE, "tests/a.spec.mjs": TWO_TESTS.replace("SECOND_ROLE", "status")},
     "expect": [{"patternId": "#5a", "file": "pages/counter.mjs", "at": "if (await region.isVisible())",
                 "classification": EXECUTED}]},
    {"id": "fp14-typescript-pom-flag", "kind": "fp",
     "files": {"pages/counter.ts": TS_PAGE, "tests/a.spec.ts": TS_SPEC.replace("STRICT", "true")},
     "expect": [{"patternId": "#5a", "file": "pages/counter.ts", "at": "if (this.strict)",
                 "classification": EXECUTED}]},
    # ------------------------------------------------------------- not covered
    {"id": "nc01-skipped-test", "kind": "nc",
     "files": {"tests/a.spec.mjs": spec(SPEC_GATE.format(role="banner", text="Welcome")).replace("test(\"", "test.skip(\"", 1)},
     "expect": [{"patternId": "#5a", "file": "tests/a.spec.mjs", "at": "if (await region.isVisible())",
                 "classification": NOT_COVERED}]},
    {"id": "nc02-failing-test", "kind": "nc",
     "files": {"tests/a.spec.mjs": spec(SPEC_GATE.format(role="banner", text="Welcome")
                                        + '  await expect(page.getByRole("status")).toHaveText("Count: 3", { timeout: 500 });\n')},
     "expect": [{"patternId": "#5a", "file": "tests/a.spec.mjs", "at": "if (await region.isVisible())",
                 "classification": NOT_COVERED}]},
    {"id": "nc03-helper-never-called", "kind": "nc",
     "files": {"pages/counter.mjs": COUNTER_PAGE,
               "tests/a.spec.mjs": pom_spec("  const counter = new CounterPage(page);\n  await counter.open();\n"
                                            "  await counter.increment();\n"
                                            "  await expect(page.getByRole(\"status\")).toHaveText(\"Count: 1\");\n")},
     "expect": [{"patternId": "#5a", "file": "pages/counter.mjs", "at": "if (this.strict)",
                 "classification": NOT_COVERED, "flip": "not-reached"}]},
]

EDGE_GATE = '''  await page.goto("/");
  const status = page.getByRole("status");
  if (await status.isVisible()) {{
    {body}
  }}
'''

EDGE_CASES = [
    ("edge01-soft-assertion", 'await expect.soft(status).toHaveText("Count: 0");', "executed", "flipped-fails-as-expected"),
    ("edge02-poll-assertion", 'await expect.poll(async () => status.textContent(), { timeout: 1000 }).toBe("Count: 0");',
     "executed", "flipped-fails-as-expected"),
    ("edge03-vacuous-negation", 'await expect(page.getByRole("alert")).not.toBeVisible();', "executed", "flipped-fails-as-expected"),
    ("edge04-topass-wrapper", 'await expect(async () => { await expect(status).toHaveText("Count: 0"); }).toPass({ timeout: 2000 });',
     "executed", "flip-excluded"),
]

CASES += [
    {"id": cid, "kind": "edge",
     "files": {"tests/a.spec.mjs": spec(EDGE_GATE.format(body=body))},
     "expect": [{"patternId": "#5a", "file": "tests/a.spec.mjs", "at": "if (await status.isVisible())",
                 "classification": rg, "flip": flip}]}
    for cid, body, rg, flip in EDGE_CASES
]

FALLBACK_READ = '''  await page.goto("/");
  const text = await page.getByRole("{role}").textContent({{ timeout: 500 }}).catch(() => "");
  expect(text).toBe("{expected}");
'''

CASES += [
    {"id": "tp15-swallowed-read-fallback", "kind": "tp",
     "files": {"tests/a.spec.mjs": spec(FALLBACK_READ.format(role="alert", expected=""))},
     "expect": [{"patternId": "#3", "file": "tests/a.spec.mjs", "at": ".catch(() => \"\")",
                 "classification": SWALLOWED, "without_v8": EXECUTED,
                 # live: the reader can fail; the row carries a vacuity note (it checked the fallback)
                 "flip": "flipped-fails-as-expected"}]},
    {"id": "fp15-swallowed-read-succeeds", "kind": "fp",
     "files": {"tests/a.spec.mjs": spec(FALLBACK_READ.format(role="status", expected="Count: 0"))},
     "expect": [{"patternId": "#3", "file": "tests/a.spec.mjs", "at": ".catch(() => \"\")",
                 "classification": EXECUTED, "flip": "flipped-fails-as-expected"}]},
]

# Playwright reads CLI file filters as regular expressions: a bracketed route-style file name only
# matches when flip.mjs escapes it.
CASES += [
    {"id": "edge05-bracket-file-name", "kind": "edge",
     "files": {"tests/[id].spec.mjs": spec(SPEC_GATE.format(role="banner", text="Welcome"))},
     "expect": [{"patternId": "#5a", "file": "tests/[id].spec.mjs", "at": "if (await region.isVisible())",
                 "classification": NEVER, "flip": "flipped-still-passes"}]},
]

# Helper / page-object / fixture flips. "flip_no_steps" runs flip.mjs without rotten-green steps,
# so tests are found through the static import graph and proven per test with V8 coverage.
SHARED_HELPER = '''import { expect } from "@playwright/test";

export async function expectStatus(page, text) {
  const status = page.getByRole("status");
  if (await status.isVisible()) {
    await expect(status).toHaveText(text, { timeout: 500 });
  }
}
'''

SHARED_HELPER_SPEC = f'''{HEADER}import {{ expectStatus }} from "../helpers/status.mjs";

test("checks the status", async ({{ page }}) => {{
  await page.goto("/");
  await expectStatus(page, "Count: 0");
}});

test("checks the status but swallows the failure", async ({{ page }}) => {{
  await page.goto("/");
  await expectStatus(page, "Count: 0").catch(() => {{}});
}});

test("never calls the helper", async ({{ page }}) => {{
  await page.goto("/");
  await expect(page.getByRole("status")).toHaveText("Count: 0");
}});
'''

FIXTURES = '''import { test as base, expect } from "@playwright/test";

export const test = base.extend({
  counter: async ({ page }, use) => {
    await page.goto("/");
    const banner = page.getByRole("banner");
    if (await banner.isVisible()) {
      await expect(banner).toHaveText("Welcome");
    }
    await use(page.getByRole("status"));
  },
});
export { expect };
'''

FIXTURES_SPEC = '''import { test, expect } from "../fixtures.mjs";

test("uses the counter fixture", async ({ counter }) => {
  await expect(counter).toHaveText("Count: 0");
});

test("does not use the fixture", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("status")).toHaveText("Count: 0");
});
'''

for suffix, no_steps in (("", False), ("-static", True)):
    CASES += [
        {"id": f"helper01-shared-helper-one-caller-swallows{suffix}", "kind": "edge", "flip_no_steps": no_steps,
         "files": {"helpers/status.mjs": SHARED_HELPER, "tests/a.spec.mjs": SHARED_HELPER_SPEC},
         "expect": [{"patternId": "#5a", "file": "helpers/status.mjs", "at": "if (await status.isVisible())",
                     "classification": EXECUTED, "flip": "flipped-still-passes",
                     "still_passing": ["checks the status but swallows the failure"],
                     "live": ["checks the status"]}]},
        {"id": f"helper02-fixture-gate{suffix}", "kind": "edge", "flip_no_steps": no_steps,
         "files": {"fixtures.mjs": FIXTURES, "tests/a.spec.mjs": FIXTURES_SPEC},
         "expect": [{"patternId": "#5a", "file": "fixtures.mjs", "at": "if (await banner.isVisible())",
                     "classification": NEVER, "flip": "flipped-still-passes",
                     "still_passing": ["uses the counter fixture"], "live": []}]},
    ]

# Gate flip (#5a): the gate is true on today's app, so the gated assertion is live, but forcing the
# gate to its skip branch (a feature break that hides the control) still passes. Mirrors the
# emdash widgets.spec.ts:209 case (exec-proof).
GATE_CASE = '''  await page.goto("/");
  const button = page.getByRole("button", {{ name: "Increment" }});
  if (await button.isVisible().catch(() => false)) {{
    await button.click();
    await expect(page.getByRole("status")).toHaveText("Count: 1");
  }}
{after}'''

CASES += [
    {"id": "gate01-visible-control-gate", "kind": "edge",
     "files": {"tests/a.spec.mjs": spec(GATE_CASE.format(after=""))},
     "expect": [{"patternId": "#5a", "file": "tests/a.spec.mjs", "at": "if (await button.isVisible()",
                 "classification": EXECUTED, "flip": "flipped-fails-as-expected", "gate": "gate-skippable"}]},
    {"id": "gate02-gate-required", "kind": "edge",
     "files": {"tests/a.spec.mjs": spec(GATE_CASE.format(
         after='  await expect(page.getByRole("status")).toHaveText("Count: 1", { timeout: 1000 });\n'))},
     "expect": [{"patternId": "#5a", "file": "tests/a.spec.mjs", "at": "if (await button.isVisible()",
                 "classification": EXECUTED, "flip": "flipped-fails-as-expected", "gate": "gate-required"}]},
]

# Codex review C1/C2: an else-branch assertion is skipped by forcing the condition TRUE; a condition
# that acts (a click inside it) is never forced (gate-unsupported). gate05: the test skips itself.
CASES += [
    {"id": "gate03-else-branch-assertion", "kind": "edge",
     "files": {"tests/a.spec.mjs": spec('''  await page.goto("/");
  const banner = page.getByRole("banner");
  if (await banner.isVisible()) {
    console.log("banner shown");
  } else {
    await expect(page.getByRole("status")).toHaveText("Count: 0");
  }
''')},
     "expect": [{"patternId": "#5a", "file": "tests/a.spec.mjs", "at": "if (await banner.isVisible())",
                 "classification": EXECUTED, "flip": "flipped-fails-as-expected", "gate": "gate-skippable"}]},
    {"id": "gate04-acting-condition", "kind": "edge",
     "files": {"tests/a.spec.mjs": spec('''  await page.goto("/");
  const button = page.getByRole("button", { name: "Increment" });
  if (await button.click().then(() => true)) {
    await expect(page.getByRole("status")).toHaveText("Count: 1");
  }
''')},
     "expect": [{"patternId": "#5a", "file": "tests/a.spec.mjs", "at": "if (await button.click()",
                 "classification": EXECUTED, "flip": "flipped-fails-as-expected", "gate": "gate-unsupported"}]},
    {"id": "gate05-skip-branch", "kind": "edge",
     "files": {"tests/a.spec.mjs": spec('''  await page.goto("/");
  const status = page.getByRole("status");
  if (await status.isVisible()) {
    await expect(status).toHaveText("Count: 0");
  } else {
    test.skip(true, "no status region");
  }
''')},
     "expect": [{"patternId": "#5a", "file": "tests/a.spec.mjs", "at": "if (await status.isVisible())",
                 "classification": EXECUTED, "flip": "flipped-fails-as-expected", "gate": "gate-skipped"}]},
]

# Codex review C4: reach is per Playwright project. The helper runs only in project "a"; project "b"
# passes the flip without reaching it and must not turn the live result into "still passes".
PROJECT_HELPER = '''import { expect } from "@playwright/test";

export async function verifyStatus(page) {
  const status = page.getByRole("status");
  if (await status.isVisible()) {
    await expect(status).toHaveText("Count: 0");
  }
}
'''

PROJECT_SPEC = f'''{HEADER}import {{ verifyStatus }} from "../helpers/status.mjs";

test("checks the status in project a only", async ({{ page }}, testInfo) => {{
  await page.goto("/");
  if (testInfo.project.name === "a") await verifyStatus(page);
  await expect(page.getByRole("button", {{ name: "Increment" }})).toBeVisible();
}});
'''

CASES += [
    {"id": "gate06-project-keyed-reach", "kind": "edge", "projects": ["a", "b"],
     "files": {"helpers/status.mjs": PROJECT_HELPER, "tests/a.spec.mjs": PROJECT_SPEC},
     "expect": [{"patternId": "#5a", "file": "helpers/status.mjs", "at": "if (await status.isVisible())",
                 "classification": EXECUTED, "flip": "flipped-fails-as-expected", "gate": "gate-skippable"}]},
]

# better-chatbot (exec-proof2 case 2): Playwright reports tests at another line than their source.
# A local `test` wrapper makes every test report the wrapper's line, so a source-line selection
# loads no test; flip.mjs maps static tests to reported locations by title (`--list`).
SHIFTED_SPEC = '''import { test as base, expect } from "@playwright/test";
const test = Object.assign((title, fn) => base(title, fn), base);

test("shifted gate", async ({ page }) => {
  await page.goto("/");
  const banner = page.getByRole("banner");
  if (await banner.isVisible()) {
    await expect(banner).toHaveText("Welcome");
  }
});

test("shifted neighbour", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("status")).toHaveText("Count: 0");
});
'''

for suffix, no_steps in (("", False), ("-static", True)):
    CASES += [
        {"id": f"edge06-shifted-test-locations{suffix}", "kind": "edge", "flip_no_steps": no_steps,
         "files": {"tests/a.spec.mjs": SHIFTED_SPEC},
         "expect": [{"patternId": "#5a", "file": "tests/a.spec.mjs", "at": "if (await banner.isVisible())",
                     "classification": NEVER, "flip": "flipped-still-passes",
                     "still_passing": ["shifted gate"], "live": []}]},
    ]
