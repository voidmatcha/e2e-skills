# SPDX-License-Identifier: Apache-2.0
"""Executable fixtures for scripts/rotten-green/cypress-flip.mjs.

Each case is a tiny Cypress project against the shared counter app
(scripts/evals/fixtures/cypress/app/index.html: a heading "Counter", a status
"Count: 0", an "Increment" button, no alert; `/?uncaught-fault` makes the
button's click handler throw). Specs live here as strings, not as files, so the
repository self-scan never sees these deliberate smells.

kind:
  tp     a real false green: the check must expose it
  guard  the same shape, but healthy: the check must not report a false green
  edge   soundness probes scored only on their own expectation

at is a unique substring on the candidate's line. With `pattern` the candidate
comes from the bundled scanner (that P0 finding on that line must exist);
without it the line is passed as --target. `specs` are passed as --spec (needed
when the candidate is not in a spec file).

expect.flip is the row verdict; expect.gate the gate-flip verdict (#5a);
the remaining keys are checked against the row as documented in
scripts/evals/run-cypress-flip-fixtures.py.
"""

CONFIG = '''import { defineConfig } from "cypress";

export default defineConfig({
  e2e: {
    baseUrl: process.env.FIXTURE_BASE_URL,
    specPattern: "cypress/e2e/**/*.cy.js",
    supportFile: __SUPPORT__,
  },
  retries: 0,
  screenshotOnRunFailure: false,
  video: false,
});
'''


def spec(body: str) -> str:
    return 'describe("counter", () => {\n' + body + "});\n"


CASES = [
    {
        "id": "tp-gated-should",
        "kind": "tp",
        "pattern": "#5a",
        "at": 'if ($body.find("[role=alert]").length)',
        "files": {"cypress/e2e/case.cy.js": spec('''  it("shows the saved alert", () => {
    cy.visit("/");
    cy.contains("button", "Increment").click();
    cy.get("body").then(($body) => {
      if ($body.find("[role=alert]").length) {
        cy.get("[role=alert]").should("contain", "Saved");
      }
    });
  });
''')},
        "expect": {"flip": "flipped-still-passes", "gate": "gate-skippable"},
    },
    {
        "id": "tp-gated-direct",
        "kind": "tp",
        "pattern": "#5a",
        "at": 'if (Cypress.env("strict"))',
        "files": {"cypress/e2e/case.cy.js": spec('''  it("counts one click", () => {
    cy.visit("/");
    cy.contains("button", "Increment").click();
    if (Cypress.env("strict")) {
      cy.get("[role=status]").should("have.text", "Count: 1");
    }
  });
''')},
        "expect": {"flip": "flipped-still-passes", "gate": "gate-skippable"},
    },
    {
        "id": "tp-gate-true-today",
        "kind": "tp",
        "pattern": "#5a",
        "at": 'if ($body.find("h1").length)',
        "files": {"cypress/e2e/case.cy.js": spec('''  it("shows the heading", () => {
    cy.visit("/");
    cy.get("body").then(($body) => {
      if ($body.find("h1").length) {
        cy.get("h1").should("have.text", "Counter");
      }
    });
  });
''')},
        # The gated assertion is live on today's data, yet removing the heading keeps the test green.
        "expect": {"flip": "flipped-fails-as-expected", "gate": "gate-skippable"},
    },
    {
        "id": "tp-swallowed-expect",
        "kind": "tp",
        "pattern": "#3",
        "at": "} catch (error) {",
        "files": {"cypress/e2e/case.cy.js": spec('''  it("reads the count", () => {
    cy.visit("/");
    cy.get("[role=status]").then(($status) => {
      try {
        expect($status.text()).to.eq("Count: 0");
      } catch (error) {
        // not ready yet
      }
    });
  });
''')},
        "expect": {"flip": "flipped-still-passes"},
    },
    {
        "id": "tp-fail-handler-masks",
        "kind": "tp",
        "pattern": "#3b",
        "at": 'cy.on("fail"',
        "files": {"cypress/e2e/case.cy.js": spec('''  it("counts five clicks", () => {
    cy.on("fail", () => false);
    cy.visit("/");
    cy.contains("button", "Increment").click();
    cy.get("[role=status]").should("have.text", "Count: 5");
  });
''')},
        "expect": {"flip": "handler-masks-failure", "masked": 1},
    },
    {
        "id": "tp-fail-handler-assertion",
        "kind": "tp",
        "at": '.should("have.text", "Count: 5")',
        "files": {"cypress/e2e/case.cy.js": spec('''  it("counts five clicks", () => {
    cy.on("fail", () => false);
    cy.visit("/");
    cy.contains("button", "Increment").click();
    cy.get("[role=status]").should("have.text", "Count: 5");
  });
''')},
        # The original polarity fails and is swallowed; the inverted one passes.
        "expect": {"flip": "flipped-still-passes"},
    },
    {
        "id": "tp-uncaught-handler-masks",
        "kind": "tp",
        "pattern": "#3b",
        "at": 'Cypress.on("uncaught:exception"',
        "files": {"cypress/e2e/case.cy.js": '''Cypress.on("uncaught:exception", () => false);

describe("counter", () => {
  it("increments", () => {
    cy.visit("/?uncaught-fault");
    cy.contains("button", "Increment").click();
    cy.get("h1").should("have.text", "Counter");
  });

  it("renders", () => {
    cy.visit("/");
    cy.get("h1").should("have.text", "Counter");
  });
});
'''},
        "expect": {"flip": "handler-masks-failure", "masked": 1, "swallowed_uncaught": 1},
    },
    {
        "id": "tp-uncaught-handler-support",
        "kind": "tp",
        "pattern": "#3b",
        "at": 'Cypress.on("uncaught:exception"',
        "support": "cypress/support/e2e.js",
        "specs": ["cypress/e2e/case.cy.js"],
        "files": {
            "cypress/support/e2e.js": 'Cypress.on("uncaught:exception", () => false);\n',
            "cypress/e2e/case.cy.js": spec('''  it("increments", () => {
    cy.visit("/?uncaught-fault");
    cy.contains("button", "Increment").click();
    cy.get("h1").should("have.text", "Counter");
  });
'''),
        },
        "candidate_file": "cypress/support/e2e.js",
        "expect": {"flip": "handler-masks-failure", "masked": 1, "swallowed_uncaught": 1},
    },
    {
        "id": "tp-empty-contain",
        "kind": "tp",
        "at": '.should("contain", "")',
        "files": {"cypress/e2e/case.cy.js": spec('''  it("shows the count", () => {
    cy.visit("/");
    cy.get("[role=status]").should("contain", "");
  });
''')},
        # It runs (so the flip fails), but an empty substring passes on any text.
        "expect": {"flip": "flipped-fails-as-expected", "static_vacuity": True, "execution_is_evidence": False},
    },
    {
        "id": "tp-only-hides-tests",
        "kind": "tp",
        "pattern": "#7",
        "at": 'it.only("renders"',
        "files": {"cypress/e2e/case.cy.js": spec('''  it.only("renders", () => {
    cy.visit("/");
    cy.get("h1").should("have.text", "Counter");
  });

  it("increments", () => {
    cy.visit("/");
    cy.contains("button", "Increment").click();
    cy.get("[role=status]").should("have.text", "Count: 1");
  });

  it("increments twice", () => {
    cy.visit("/");
    cy.contains("button", "Increment").click().click();
    cy.get("[role=status]").should("have.text", "Count: 2");
  });
''')},
        # "increments twice" guards behaviour the app does not have: it fails once it runs.
        "expect": {"flip": "only-hides-tests", "hidden": ["counter > increments", "counter > increments twice"],
                   "hidden_failed": ["counter > increments twice"]},
    },
    {
        "id": "guard-healthy-should",
        "kind": "guard",
        "at": '.should("have.text", "Count: 1")',
        "files": {"cypress/e2e/case.cy.js": spec('''  it("counts one click", () => {
    cy.visit("/");
    cy.contains("button", "Increment").click();
    cy.get("[role=status]").should("have.text", "Count: 1");
  });

  it("is not selected", () => {
    throw new Error("the flip must not run this test");
  });
''')},
        "expect": {"flip": "flipped-fails-as-expected"},
    },
    {
        "id": "guard-healthy-and",
        "kind": "guard",
        "at": '.and("have.text", "Counter")',
        "files": {"cypress/e2e/case.cy.js": spec('''  it("shows the heading", () => {
    cy.visit("/");
    cy.get("h1")
      .should("be.visible")
      .and("have.text", "Counter");
  });
''')},
        "expect": {"flip": "flipped-fails-as-expected"},
    },
    {
        "id": "guard-healthy-expect",
        "kind": "guard",
        "at": 'expect($status.text()).to.eq("Count: 0")',
        "files": {"cypress/e2e/case.cy.js": spec('''  it("reads the count", () => {
    cy.visit("/");
    cy.get("[role=status]").then(($status) => {
      expect($status.text()).to.eq("Count: 0");
    });
  });
''')},
        "expect": {"flip": "flipped-fails-as-expected"},
    },
    {
        "id": "guard-callback-should",
        "kind": "guard",
        "at": "expect($status.text()).to.match(/Count: 1/)",
        "files": {"cypress/e2e/case.cy.js": spec('''  it("counts one click", () => {
    cy.visit("/");
    cy.contains("button", "Increment").click();
    cy.get("[role=status]").should(($status) => {
      expect($status.text()).to.match(/Count: 1/);
    });
  });
''')},
        "expect": {"flip": "flipped-fails-as-expected"},
    },
    {
        "id": "guard-try-around-command",
        "kind": "guard",
        "at": "try {",
        "files": {"cypress/e2e/case.cy.js": spec('''  it("shows the heading", () => {
    cy.visit("/");
    try {
      cy.get("h1").should("have.text", "Counter");
    } catch (error) {
      // no heading
    }
  });
''')},
        # A try/catch cannot catch a queued Cypress command: the assertion is live.
        "expect": {"flip": "flipped-fails-as-expected"},
    },
    {
        "id": "guard-gate-required",
        "kind": "guard",
        "pattern": "#5a",
        "at": 'if ($body.find("h1").length)',
        "files": {"cypress/e2e/case.cy.js": spec('''  it("shows the heading", () => {
    let checked = false;
    cy.visit("/");
    cy.get("body").then(($body) => {
      if ($body.find("h1").length) {
        cy.get("h1").should("have.text", "Counter").then(() => {
          checked = true;
        });
      }
    });
    cy.then(() => {
      expect(checked).to.eq(true);
    });
  });
''')},
        "expect": {"flip": "flipped-fails-as-expected", "gate": "gate-required"},
    },
    {
        "id": "guard-handler-inert",
        "kind": "guard",
        "pattern": "#3b",
        "at": 'Cypress.on("uncaught:exception"',
        "files": {"cypress/e2e/case.cy.js": '''Cypress.on("uncaught:exception", () => false);

describe("counter", () => {
  it("increments", () => {
    cy.visit("/");
    cy.contains("button", "Increment").click();
    cy.get("[role=status]").should("have.text", "Count: 1");
  });
});
'''},
        "expect": {"flip": "handler-inert", "swallowed_uncaught": 0},
    },
    {
        "id": "guard-only-single-test",
        "kind": "guard",
        "pattern": "#7",
        "at": 'it.only("renders"',
        "files": {"cypress/e2e/case.cy.js": spec('''  it.only("renders", () => {
    cy.visit("/");
    cy.get("h1").should("have.text", "Counter");
  });
''')},
        "expect": {"flip": "only-hides-nothing"},
    },
    {
        "id": "edge-negative-original",
        "kind": "edge",
        "at": '.should("not.exist")',
        "files": {"cypress/e2e/case.cy.js": spec('''  it("has no alert", () => {
    cy.visit("/");
    cy.get("[role=alert]").should("not.exist");
  });
''')},
        "expect": {"flip": "flipped-fails-as-expected", "vacuity_risk": True},
    },
    {
        "id": "edge-helper-never-called",
        "kind": "edge",
        "pattern": "#5a",
        "at": "if (strict) {",
        "files": {"cypress/e2e/case.cy.js": '''function verifyCount(count, strict) {
  if (strict) {
    cy.get("[role=status]").should("have.text", `Count: ${count}`);
  }
}

describe("counter", () => {
  it("renders", () => {
    cy.visit("/");
    cy.get("h1").should("have.text", "Counter");
  });
});
'''},
        "expect": {"flip": "not-reached"},
    },
    {
        "id": "tp-custom-command-gate",
        "kind": "tp",
        "at": "if (strict) {",
        "support": "cypress/support/e2e.js",
        "specs": ["cypress/e2e/case.cy.js"],
        "candidate_file": "cypress/support/e2e.js",
        "files": {
            "cypress/support/e2e.js": '''Cypress.Commands.add("verifyCount", (count, strict) => {
  if (strict) {
    cy.get("[role=status]").should("have.text", "Count: " + count);
  }
});
''',
            "cypress/e2e/case.cy.js": spec('''  it("counts one click", () => {
    cy.visit("/");
    cy.contains("button", "Increment").click();
    cy.verifyCount(7);
  });
'''),
        },
        # The custom command is entered (reach marker) but its assertion never runs.
        "expect": {"flip": "flipped-still-passes", "gate": "gate-skippable"},
    },
    {
        "id": "tp-gated-else",
        "kind": "tp",
        "at": 'if (!$body.find("[role=alert]").length)',
        "files": {"cypress/e2e/case.cy.js": spec('''  it("shows the saved alert", () => {
    cy.visit("/");
    cy.contains("button", "Increment").click();
    cy.get("body").then(($body) => {
      if (!$body.find("[role=alert]").length) {
        cy.log("no alert");
      } else {
        cy.get("[role=alert]").should("contain", "Saved");
      }
    });
  });
''')},
        # The assertion sits in the else branch: the gate is forced true to skip it.
        "expect": {"flip": "flipped-still-passes", "gate": "gate-skippable", "gate_forced": "true"},
    },
    {
        "id": "edge-gate-unsupported",
        "kind": "edge",
        "at": "if (alertShown($body))",
        "files": {"cypress/e2e/case.cy.js": '''const alertShown = ($body) => $body.find("[role=alert]").length > 0;

describe("counter", () => {
  it("shows the saved alert", () => {
    cy.visit("/");
    cy.get("body").then(($body) => {
      if (alertShown($body)) {
        cy.get("[role=alert]").should("contain", "Saved");
      }
    });
  });
});
'''},
        # The condition calls a project function: forcing it could drop a side effect.
        "expect": {"flip": "flipped-still-passes", "gate": "gate-unsupported"},
    },
    {
        "id": "guard-same-title-other-describe",
        "kind": "guard",
        "at": '.should("have.text", "Count: 0")',
        "files": {"cypress/e2e/case.cy.js": '''describe("status", () => {
  it("renders", () => {
    cy.visit("/");
    cy.get("[role=status]").should("have.text", "Count: 0");
  });
});

describe("heading", () => {
  it("renders", () => {
    cy.visit("/");
  });
});
'''},
        # The same-titled test in the other describe passes without the site: it is not this code's test.
        "expect": {"flip": "flipped-fails-as-expected", "judged": ["status > renders"]},
    },
    {
        "id": "edge-shared-helper-mixed",
        "kind": "edge",
        "at": "if (strict) {",
        "files": {"cypress/e2e/case.cy.js": '''function verifyCount(count, strict) {
  if (strict) {
    cy.get("[role=status]").should("have.text", `Count: ${count}`);
  }
}

describe("counter", () => {
  it("checks the count", () => {
    cy.visit("/");
    verifyCount(0, true);
  });

  it("calls the helper without checking", () => {
    cy.visit("/");
    verifyCount(7, false);
  });
});
'''},
        # One reaching test fails with the assertion inverted: the assertion is live. The test that
        # passes without it is listed (mixed), not turned into the row verdict.
        "expect": {"flip": "flipped-fails-as-expected", "gate": "gate-skippable", "mixed": True,
                   "still_passing": ["counter > calls the helper without checking"]},
    },
    {
        "id": "guard-both-polarities-with-unrelated-swallow",
        "kind": "guard",
        "at": "expect(attempts++).to.eq(0)",
        "files": {"cypress/e2e/case.cy.js": spec('''  it("retries", () => {
    let attempts = 0;
    cy.visit("/");
    cy.get("body").then(() => {
      try {
        expect(1).to.eq(2);
      } catch (error) {
        // an unrelated optional check
      }
    });
    cy.get("h1").should(() => {
      expect(attempts++).to.eq(0);
    });
  });
''')},
        # Both polarities pass at the site (the callback is retried) and the test swallows an
        # unrelated failure elsewhere: inconclusive, never a false green claim.
        "expect": {"flip": "flip-error"},
    },
    {
        "id": "edge-hidden-by-only",
        "kind": "edge",
        "at": '.should("have.text", "Count: 1")',
        "files": {"cypress/e2e/case.cy.js": spec('''  it.only("renders", () => {
    cy.visit("/");
    cy.get("h1").should("have.text", "Counter");
  });

  it("increments", () => {
    cy.visit("/");
    cy.contains("button", "Increment").click();
    cy.get("[role=status]").should("have.text", "Count: 1");
  });
''')},
        # The assertion's own test never runs: the flip must not call it live or dead.
        "expect": {"flip": "not-reached"},
    },
]
