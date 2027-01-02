# The test-authoring memo on three open source apps (2027-01-02)

This page records whether adding the [memo](../test-authoring-memo.md) helps coding agents write end-to-end tests that catch more faults.

**In short:** tests written with the memo caught 76.1% of 58 injected faults, and tests written without it caught 61.5%. Nearly all of the gain was on error paths. More than half of it came from one app, and the tests were also longer, so do not expect the same number on your project.

## Setup

- Six features, two in each of three small open source apps that save to a server: vikunja, openchore and surmai.
- A Codex model that had not seen the memo read the product code and proposed ten faults per feature: five on the normal flow and five where something goes wrong. We kept the 58 of 60 whose check test passed twice on the normal app and failed twice on the broken one.
- Claude Sonnet 5.6 and Codex gpt-6.2-sol each wrote a test for every feature three times with the memo and three times without it: 72 tests. The request was the same and did not hint at error cases. The only difference was the memo at the end of `CLAUDE.md` or `AGENTS.md`.
- A test counts as catching a fault only when it passes twice on the normal app and fails twice on the broken one. No model judged the results.
- The faults, scoring and decision rules were fixed before the scored runs. An independent audit recomputed the figures from the raw records and got the same rates.

## Results

| Faults | Number | Without the memo | With the memo | Difference in points (95% interval) |
| --- | ---: | ---: | ---: | --- |
| All | 58 | 61.5% | 76.1% | +14.7 (+7.5 to +22.7) |
| Error paths | 28 | 45.8% | 72.6% | +26.8 (+14.9 to +38.7) |
| Normal flow | 30 | 76.1% | 79.4% | +3.3 (−2.8 to +10.6) |

The gain was +14.4 points with Claude and +14.9 with Codex. By app it was +30.7 for vikunja, +7.9 for openchore and +5.8 for surmai. Two models sorted the faults before any result was known: on the 14 that both said the memo covers the gain was +29.8 points, and on the other 44 it was +9.8.

All 72 tests passed on the normal app, and no agent changed product code.

## Limits

- Three apps and six features. The intervals cover only these features; resampling whole features gives +3.2 to +27.8.
- Half of the faults were error paths by design, and the overall figure depends on that share.
- Five faults carry about half of the gain.
- The agents were not blocked from reading the fault list. We checked the transcripts and found that none did.
- Tests written with the memo were about 1.7 times longer and took longer to write. We cannot separate what the memo says from the effect of writing more.
- We did not measure whether the longer tests break more often on harmless changes.
- The memo's `When a test fails:` lines were not measured here.
- Claude runs in both conditions also loaded two personal instruction lines unrelated to testing.
