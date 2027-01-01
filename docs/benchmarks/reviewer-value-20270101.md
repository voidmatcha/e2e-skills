# The full review skill against a plain agent (2027-01-01)

This page records the measurement after which `e2e-reviewer` was cut to one short file.

**In short:** on batches of eight specs, the 3.13.0 skill found no more gaps than the same agent without it. The agent alone found 73.3% of the planted gaps, 73.3% with a scanner report, and 71.7% with the scanner report and the skill. The sample can only show differences of about 15 to 20 points, so this is not proof that the skill has no effect.

## Setup

- Three open-source apps: openchore, surmai and pocket-id. We weakened 20 tests so that each one stayed green with a real defect in the app. We ran every one: the original test caught the defect, and the weakened one passed three times on the normal app and three times on the broken app.
- Six batches of eight specs, three conditions, three repeats: 54 reviews by Claude Sonnet 5.6. Each review returned a ranked list of at most 12 findings. The agents could only read files.
- Conditions: the task alone; the task and a scanner report; the task, the scanner report and the whole skill folder. Tool logs confirmed that every review opened the files its condition required.
- Claude Opus 5.6 and a Codex model judged all 643 findings without knowing the condition. A gap counts as found when both agree. A false alarm is a finding both reject.
- The sample, scoring and decision rules were fixed before the first model call. Another Codex model recomputed the figures from the raw records and got the same numbers.

## Results

| | Gaps found | Found in all three repeats | False alarms | Top three correct | Cost per review | Median time |
| --- | --- | --- | --- | --- | --- | --- |
| Agent alone | 73.3% | 12 of 20 | 5.1% | 88.9% | $0.56 | 82 s |
| With a scanner report | 73.3% | 14 of 20 | 3.3% | 87.0% | $0.57 | 92 s |
| With the report and the 3.13.0 skill | 71.7% | 13 of 20 | 3.3% | 88.9% | $0.69 | 106 s |

Skill against agent alone: −1.7 points, 95% interval −10.0 to +5.0. Counting a gap when either judge accepts it gives +1.7 points, −6.7 to +10.0.

None of the 18 skill runs opened a file in the skill's `references/` folder.

## What we changed

The fixed decision rules gave "hold": not enough evidence to keep growing the skill, and one criterion short of retiring it. The later cut was a maintenance choice, not an outcome of those rules. `e2e-reviewer` now ships one short `SKILL.md` and the scanner. The pattern contracts stay in the repository as the scanner's specification, and the [runtime probes](../runtime-probes.md) stay in the npm package. **The shorter text has not been measured.**

## Limits

- 20 gaps, three apps and one reviewing model. The gaps were written by a Claude model, and no person judged the findings.
- Gaps in the same review compete for 12 places, so the real uncertainty may be larger than the intervals.
- The plain agent's top three were already 88.9% correct, which left almost no room to improve. An [earlier check](reviewer-short-skill-20261224.md) with one known gap per repository did show better ordering with the short skill: 28 of 40 in the top three against 12.
- Not measured: automatic skill selection, pull request reviews, applying fixes, and the skill without a scanner report.
- One judging batch returned an empty answer twice and was rerun, alone and unchanged, before scoring.
