# Short reviewer skill against a plain agent (2026-12-24)

`e2e-reviewer` 3.12.0 replaces the 19 KB skill body with a 3.8 KB one. This page records the measurement behind that change and what it does not show.

**In short:** the short skill put the known gap in its top three in 28 of 40 reviews, against 12 for the same agent without a skill, at about the same cost. Both found the gap in 34 of 40, so the gain is in what you see first, not in how many gaps are found.

## Setup

- 20 public repositories, each with one end-to-end test folder (up to 8 spec files) and one known gap: a test that passes while a feature a user depends on is broken. The gaps were accepted by reading the code, not by running the app.
- Two Codex models, GPT-6 Sol and GPT-6.3 Astra, medium effort, one review per repository and model: 40 reviews per row. Personal memory and hooks were off.
- The request named only the folder. Every agent was told what a gap is and was given the P0, P1 and P2 definitions.
- Two other models scored each report without knowing which row it came from; a third settled disagreements. One finding per review was drawn at random and checked against the code.

## Results

| | Known gap found | In the top three | Sampled findings rejected | Output tokens (Sol / Astra) |
| --- | --- | --- | --- | --- |
| Agent without a skill | 34 of 40 | 12 of 40 | 2 of 40 | 1 / 1 |
| `e2e-reviewer` 3.12.0 | 34 of 40 | 28 of 40 | 2 of 40 | 0.87 / 1.16 |
| Agent with two added lines | 37 of 40 | 28 of 40 | 2 of 40 | 1.06 / 1.04 |

The two added lines are the rules the skill is now built on: ask of every test whether it would still pass if the server answered success and did nothing, and order the report by the harm of the missed failure. The difference of three found gaps is within the noise of this sample.

An earlier set of 20 other repositories compared the long skill body with the same baseline: it found 30 of 40 against 33 of 40 without a skill, used about 2.7 times the output tokens, and 18 of its 40 sampled findings were rejected, mostly notes about selector style.

**When the same short skill was also told to run the scanner first**, it found 33 of 40. An ordinary review therefore no longer runs the scanner. Run it as its own step or in CI.

**Pull requests.** On 24 pull requests built from test changes that were proven by breaking the app, the short skill caught 31 of 32 reviews of a removed check (32 of 32 without a skill) and raised a new P0 or P1 on 4 of 16 reviews of a good change (7 of 16 without). These changes are cleaner than real pull requests, so this only shows that the short rules still work on a diff. In these runs the scanner was also used.

## Limits

- The 20 repositories were also used to choose the final wording from four candidates, by totals only. Treat the figures as a check, not as an estimate for new repositories.
- Every known gap is of the kind the skill asks about. Flaky waits, slow tests and style are not measured.
- Small folders, Codex models and one run per cell. The short text was not measured on Claude or on large suites.
- The measured text had one more line, a pointer to a helper script for full audits. We removed the script and that line before the release and did not repeat the runs.
- The ordering rule was not given to the plain agent. Its advantage in the top three comes from that rule, and you can get much of it by writing those two lines in your own prompt.
