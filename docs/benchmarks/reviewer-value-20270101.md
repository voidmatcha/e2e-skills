# The 3.13.0 review skill against a plain agent, and the short version after it (2027-01-01)

This page records the measurement after which `e2e-reviewer` was cut to one short file, and a second one that compares the short file with the longer skill.

**In short:** on batches of eight specs, the 3.13.0 skill found no more gaps than the same agent without it. The agent alone found 73.3% of the planted gaps, 73.3% with a scanner report, and 71.7% with the scanner report and the skill. The sample can only show differences of about 15 to 20 points, so this is not proof that the skill has no effect. Against the longer skill, [the short version](#the-short-version) showed no large drop.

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

The fixed decision rules gave "hold": not enough evidence to keep growing the skill, and one criterion short of retiring it. The later cut was a maintenance choice, not an outcome of those rules. `e2e-reviewer` now ships one short `SKILL.md` and the scanner. The pattern contracts stay in the repository as the scanner's specification, and the [runtime probes](../runtime-probes.md) stay in the npm package. The next section measures that short text.

## The short version

We compared the short skill (commit `1bd40794`, `SKILL.md` of 2,554 bytes, no references) with the longer one (commit `a2b44167`, 4,498 bytes). The longer `SKILL.md` is the 3.13.0 text; that commit also had small scanner and reference updates. Both got the same 20 gaps, six batches, prompt and scanner report as above. Each ran 18 times with Claude Sonnet 5.6, and all 36 reviews were valid on the first attempt. Two judges scored 428 findings without knowing the version. The rules were fixed before the first model call.

| | Gaps found | Found in all three repeats | False alarms | Top three correct | Cost per review | Median time |
| --- | --- | --- | --- | --- | --- | --- |
| Longer skill | 71.7% | 12 of 20 | 3.3% | 94.4% | $0.66 | 101 s |
| Short skill | 80.0% | 15 of 20 | 3.3% | 92.6% | $0.65 | 89 s |

**Result: no large drop.** The rule asked that the 95% interval for gaps found stay above −15 points and that false alarms rise by no more than 5 points. The difference was +8.3 points, interval +1.7 to +16.7. Counting a gap when either judge accepts it gives +3.3 points, 0 to +6.7.

This does not show that the short version is better, or that the two perform the same:

- An independent Codex audit got the same figures from the raw records, but would also have credited three borderline findings to the longer skill. By that reading the difference is +3.3 points, 0 to +6.7. The result stays "no large drop".
- The same public sample informed the decision to cut the skill, so it is not a fresh test.
- It covers 20 gaps, three apps, one reviewing model and only reviews with a supplied scanner report. We did not run the short version against an agent without a skill.
- One judging batch read its own saved search output from outside its workspace. It held no answers or version labels.

## Limits

These apply to the first measurement; most apply to the second as well.

- 20 gaps, three apps and one reviewing model. The gaps were written by a Claude model, and no person judged the findings.
- Gaps in the same review compete for 12 places, so the real uncertainty may be larger than the intervals.
- The plain agent's top three were already 88.9% correct, which left almost no room to improve. An [earlier check](reviewer-short-skill-20261224.md) with one known gap per repository did show better ordering with the short skill: 28 of 40 in the top three against 12.
- Not measured: automatic skill selection, pull request reviews, applying fixes, and the skill without a scanner report.
- One judging batch returned an empty answer twice and was rerun, alone and unchanged, before scoring.
