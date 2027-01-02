# The review skill, cut to a few sentences, against the same agent without it (2027-01-02)

This page records two checks made after [the earlier ones](reviewer-value-20270101.md). They ask whether any short version of `e2e-reviewer` is worth keeping.

**In short:** we could not show that the skill finds more gaps than the same agent without it. The second check came close to our limit but did not pass it. This is not proof that the skill has no effect. The skill that ships now is the minimal version measured here.

## Versions

- **No skill:** the agent and the request only.
- **Short:** the one-page skill at commit `1bd40794` (`SKILL.md` of 2,554 bytes).
- **Minimal:** the text that ships now (1,183 bytes). It keeps one question, the form of a finding and the safety rules. It drops the steps for pull requests, severity labels and running the scanner.

## Check 1: reviews with a scanner report

43 planted gaps in nine batches from six apps, 162 reviews by Claude Sonnet 5.6 and Codex gpt-6.2-sol, three repeats. Each agent received a scanner report. Two models judged the findings without knowing the version.

The formal result is **undecided**: five of the 162 reviews stayed empty after a retry, and our rule did not allow a verdict in that case. With those five filled by extra runs:

| | Gaps found | Against no skill, points (95% interval) | False alarms |
| --- | ---: | --- | ---: |
| No skill | 51.6% | | 2.3% |
| Short | 53.1% | +1.6 (−1.9 to +5.8) | 2.1% |
| Minimal | 53.9% | +2.3 (−1.9 to +7.0) | 2.9% |

To keep a skill we asked for at least +5 points with an interval above zero, or 20% less cost or time. Neither version met that; both cost 7% to 8% more. As in the second check, the minimal version gained on the older gaps (+7.5) and not on the new ones (−2.2).

## Check 2: one plain request

The agents got only the Korean sentence for "review these tests" and a list of files. The minimal skill was either installed or not. There were 180 reviews: the same 43 gaps, plus 18 unchanged specs from six public repositories. The agents loaded the skill on their own in 89 of 90 runs.

| Gaps found | Number | No skill | Minimal | Difference in points (95% interval) |
| --- | ---: | ---: | ---: | --- |
| All | 43 | 62.0% | 68.2% | +6.2 (0.0 to +12.8) |
| Claude | 43 | 55.0% | 67.4% | +12.4 (+2.3 to +22.5) |
| Codex | 43 | 69.0% | 69.0% | 0.0 (−7.8 to +7.8) |
| Gaps used while cutting the skill | 20 | 69.2% | 89.2% | +20.0 (+10.0 to +30.8) |
| New gaps | 23 | 55.8% | 50.0% | −5.8 (−13.0 to +2.2) |

The rule asked for at least +5 points, an interval above zero, no more than 5 points more wrong findings, and no fewer confirmed findings in the public repositories. Three of the four held. The interval touched zero, so the result is **no basis to keep it**.

- The gain came from the older gaps, which had informed the skill's wording. New gaps showed none.
- Four Claude runs ended without a review, three without the skill and one with it, and count as finding nothing. Leaving them out gives +8.3 (+2.1 to +14.7), which would have passed. In the gap sample that removes only the empty run with the skill, so it favors the skill. Using the retries of five first attempts that we had wrongly flagged as invalid gives +5.4 (−0.8 to +12.0), which would not.
- In the public repositories, findings that both judges called real went from 4.7 to 5.3 per review (+0.6, −0.03 to +1.2). That gain depends on three empty runs without the skill; leaving them out gives +0.2 (−0.6 to +0.8), so we do not count it as a difference. We broke the product for 12 of these findings in the three repositories we could run, and every test still passed, so all 12 were right. Eight came from one repository.
- Wrong findings did not increase. Claude reviews cost 17% more with the skill; Codex used 13% fewer weighted tokens.

## What we changed

`e2e-reviewer` now ships the minimal text and stays optional. The pull request and scanner steps were dropped with the longer text, and their loss was not measured. The [scanner guide](../scanner-cli.md) covers both tasks.

## Limits

- 43 gaps and six public repositories, two reviewing models, and no human judges. One reviewing model was also a judge.
- The second check used one Korean sentence. Other wording and languages were not measured.
- The judges did not see which version wrote a finding, but the wording could give hints: skill findings more often ended with "Fix:" or said "does nothing".
- Some of the public repositories had appeared in our earlier work, so they are not fresh samples.
- An independent audit confirmed the figures and the decision after corrections. It found a numbering error in the grouping of similar findings; the figures here are the corrected ones.
