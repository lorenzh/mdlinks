# Journal: building mdlinks with Taube + skills
Main agent: Claude Code. Workers through Taube. One entry per step: what the user would say, what the main agent did, who got what, what came back, what went wrong.

## Step 0 · Goal
User prompt: "Build a small CLI, mdlinks, that finds broken relative links and anchors in Markdown files. Node, no dependencies, with tests. Research the design with two models first, then let one agent build it while another writes the tests, review it with the other model family, and fix what the review proves."

## Step 1 · Research with two models (55 s wall clock, parallel)
- Dispatched the same brief to claude-opus-5 and gpt-6.2-sol, read-only, detached; one wait collected both.
- Both came back complete. Agreed: skip code blocks/spans, GitHub slug rules, duplicates get -1/-2, resolve relative to the file.
- Disagreed: file extension (.js vs .mjs), parser (hybrid line scan vs state machine), API shape, output format, exit code for usage errors.
- Pitfall seen live: the GPT answer's first line said "Model: GPT-6 (exact model ID unavailable)". Taube's record said gpt-6.2-sol. The self-report was useless; the runtime record was right.
- Lead decision (the main agent's job, not the user's): one contract file both workers get, so they can work without seeing each other.

## Step 2 · Build and tests in parallel (18.5 min wall clock; Codex done after ~1 min, Grok after ~17 min)
- Codex (gpt-6.2-sol, medium) wrote src/mdlinks.mjs and package.json from the contract. Grok (grok-4.7, medium) wrote 27 tests from the same contract without seeing the code. Different files, no collision.
- First meeting of code and tests: 26 of 27 pass.
- The one failure is the lead's fault, not a worker's: the contract said `main(argv)`. Codex read it as "arguments only", Grok as the full process.argv ("node", script, folder). Both readings are fair. A vague line in the brief became a failing test.
- Grok also returned a list of 15+ things the contract leaves open (link titles, CRLF, `*.MD`, paths above the root...). Codex named its own limit: constructs that span lines are not recognized. Neither was asked to fix these; they are review input.
- Wait time is set by the slowest worker: the lead waited 17 min for tests while the code was ready after 1.
- Lead decision: `main(args)` takes the arguments without node and script. The fix goes back to the agent that wrote the test, in its conversation.

## Step 2b · Test fix sent back to its author (26 s)
- Follow-up into Grok's existing conversation: "main takes args without node and script". Grok changed four calls; 27 of 27 pass. A follow-up into a live conversation is fast because the agent still has its context.

## Step 3 · Cross-family review (claude-opus-5, high; code by GPT, tests by Grok)
- Verdict: fix first. 1 needs fix, 3 should fix, 1 can fix. 13 of 17 contract clauses OK, 4 missing.
- All 27 tests were green, and the review still found a blocking bug: a list item indented four spaces is treated as code, so its broken links are never reported. Proof: a script with a 4-space nested list prints "0 broken links", the 2-space control prints the missing file.
- Other proven findings: wrapped links and definitions over two lines are missed (the code author had named this limit himself; the reviewer turned it into a proof), code inside a blockquote is scanned, an unreadable directory above the root aborts the scan, a heading in a blockquote gives no anchor.
- Green tests said only that code and tests agree with each other. Both were written from the same contract and shared its blind spots; the third model family found them.
- Lead decision: tests first. Grok adds a failing test per finding, then Codex fixes in its own conversation, then a re-review of the delta.

## Step 3b · Fix round 1 (tests first: Grok 3 min, then Codex 1.5 min)
- Grok got the five proven findings in its conversation and added one test per finding. Checked by the lead: 32 tests, 27 pass, 5 fail. The new tests fail for the stated reasons.
- Codex got the same findings in its conversation and fixed src only. Checked by the lead: 32 of 32 pass.
- The order matters: a test that failed first proves the fix did something. Each fix went to the agent that owns the file.
- Both follow-ups ran one after the other, because the second depends on the first.

## Step 3c · Re-review round 2 (7 min, same reviewer conversation)
- Findings 1-5: all RESOLVED, each with the reviewer's own proof script from round 1, not only the new tests.
- Verdict still fix first: the fix for finding 1 caused a regression (finding 6). A fenced block inside a list item followed by an outdented line makes the scanner treat the rest of the file as code: a README with 3 broken links reports 0. The commit before the fix reported all 3.
- 32 of 32 tests were green again. The fix round made one thing worse that no test covered. Without the re-review this would have shipped as "all findings fixed".
- Lead decision: fix round 2, same order (failing test from Grok, fix from Codex), then round 3, the last one before a human decides.

## Step 3d · Fix round 2 and re-review round 3 (4 min)
- Grok's follow-up failed after 15 s: "The adapter requested permission during a non-interactive dispatch. Tool: execute". Taube cancels permission requests by default; in the two earlier follow-ups Grok had not asked. No test was written.
- Lead mistake: the three dispatches were chained and the lead did not check the first result before starting the next. Codex fixed finding 6 without a failing test, and the commit "tests: regression test for finding 6" was empty.
- The reviewer caught both: finding 7 "the fix ships no test" (proof: the test suite still passes against the broken code) and finding 8, a mirror-image regression (an unclosed fence in a list item now swallows the rest of the file).
- Findings 1-6: RESOLVED, proofs rerun. Verdict: fix first, two open findings. Round 3 was the last round, so the reviewer hands findings 7 and 8 to the human instead of asking for round 4.
- Pattern across rounds: each fix in the hand-written block parser moved the bug (finding 1 -> 6 -> 8). Three rounds did not converge; the cap stopped the loop.

## Step 3e · Human decision
- The user stopped the review loop after round 3. Findings 7 and 8 stay as known gaps. Next: a new feature, spec first.

## Step 4 · Spec-driven: `--json` output
User prompt: "Add a --json output to mdlinks. Write the spec first and have it reviewed from two angles before anyone codes. Then build it from the approved spec, tests in parallel, and review it."
- 4a Spec (claude-opus-5, 2.5 min): Taube reported the run as failed, "adapter exited with status 1". The lead checked before retrying: the spec file was complete (723 words, all seven sections). This is the known bug (#136). A retry would have cost another run and overwritten a good result.
- 4b Spec review from two angles (9 min, parallel, read-only): Codex as implementer and Grok as tester, 8 findings each, each with an example input and a proposed decision.
  - Both found the same contradiction independently: one line demands byte-identical text output, another changes the usage message. Two reviewers agreeing is a strong signal.
  - Implementer angle only: `-docs` as a folder name becomes a usage error; "raw destination" cannot be produced by the existing parser; a large report piped to `head` breaks the one-document promise.
  - Tester angle only: several acceptance criteria are not one command; no criterion covers the error document, an empty tree, or unicode and quotes in paths; two different orders are specified for issues.
  - None of this needed code. Each finding costs a sentence in the spec now, instead of a review round later.
- 4c Spec revision (10 min, author's conversation): 723 -> 1106 words. 14 findings adopted, 2 changed with a reason (the author showed that the code already sorts, and that one reviewer example was not a valid link). The spec ends with a "Review decisions" list, one line per finding. Lead read the list and approved.
- 4d Build and tests in parallel from the approved spec (7 min wall clock; Codex gpt-6.2-sol, Grok grok-4.7): 18 new tests, one per acceptance criterion. First meeting of code and tests, checked by the lead: 50 of 50 pass. Step 2, from the short contract: 26 of 27.
- Grok ran without a permission problem this time. Codex reported criterion 18 honestly as "fail as written" because the other agent's tests did not exist yet when it checked.
- 4e Cross-family review (claude-opus-5, 7 min): approve in round 1. 0 findings, 18 of 18 criteria run command by command, text-mode output byte-identical to the base commit. No fix round.

## Comparison: short contract (steps 1-3) vs reviewed spec (step 4)
| | Short contract | Reviewed spec |
|---|---|---|
| Work before any code | ~1 min research + contract by the lead | ~22 min: spec 2.5, two-angle review 9, revision 10 |
| Build + tests in parallel | 18.5 min | 7 min |
| Tests passing at first meeting | 26 of 27 | 50 of 50 |
| First review | fix first, 5 proven findings | approve, 0 findings |
| Review rounds | 3, not converged, 2 findings left for the human | 1 |
| Total wall clock | ~50 min, unfinished | ~36 min, approved |
Caveat: one project, one feature each, and the features differ (a Markdown parser is harder than an output format). The direction is clear, the size of the effect is not measured.

## What went wrong along the way (all real, this run)
1. A vague line in the lead's contract (`main(argv)`) became a failing test.
2. A worker's self-reported model was wrong ("GPT-6"); Taube's record was right.
3. Green tests hid a blocking bug; code and tests shared the contract's blind spots.
4. A fix caused a regression, twice (finding 1 -> 6 -> 8).
5. A follow-up failed in 15 s on a permission request Taube cancels by default.
6. The lead chained three dispatches without checking the first; a fix shipped without its test.
7. A run was reported "failed" although its result was complete (Taube bug #136); checking first saved a rerun.
8. The slowest worker sets the wait: 17 min for tests while the code was done after 1.
9. The latest Claude model was not reachable: the adapter's model list was stale, also after updating the adapter.

## Step 5 · Competing implementations for the two open parser findings (7 and 8)
User prompt: "Findings 7 and 8 are still open. Let two agents fix them independently, each in its own copy, and keep the better one. Have the reviewer write the failing tests first so both get the same target."
- 5a Same target for both (claude-opus-5, 1.5 min, reviewer's conversation): two tests added. Checked by the lead: 52 tests, 51 pass, the finding 8 test fails. The reviewer also kept a probe with 14 fence shapes (6 lose the tail today) for judging.
- 5b Two agents, two copies (14 min, parallel, one git worktree and branch each): Codex (gpt-6.2-sol, +54/-33) and Grok (grok-4.7, +52/-16). Checked by the lead in both copies: 52 of 52 tests pass in each. Both restructured the fence tracking instead of patching, and each named one input it was unsure about. The tests cannot tell the two apart.
- 5c Judging (claude-opus-5, 5.5 min, reviewer's conversation): winner A (Codex). The judge ran its seven proofs, a 14-shape probe, and both candidates over 30044 documents (3 corpora + 30000 fuzzed): they differ on 5, and A matches a reference Markdown parser on all 5, B on none. No crashes, no performance problem in either.
- The judge also found its own mistake. Its finding 6 from review round 2 was wrong: the behavior it demanded ("a fenced block in a list item with an outdented line must not silence the rest of the file", as its test encodes it) is not what a reference Markdown parser does. The fix for finding 6 then created finding 8. Reverting that one fix and deleting the finding 6 test brings the parser to 21 of 21 against the reference; the winner reaches 18 of 21 because the wrong test holds it back.
- Checked by the lead: with the fix for finding 6 reverted, the finding 8 test passes and only the finding 6 test fails (51 of 52).
- What this adds: a proof shows that behavior changed, not that the new behavior is right. In round 2 the reviewer compared with the previous commit; a reference implementation would have caught it. Two of the three review rounds chased a bug the review itself had created. The competition did not pick the final answer, but the judging that compared both against a reference exposed the wrong premise.
- 10th thing that went wrong: a reviewer's proven finding was wrong, and nobody checked the reviewer.
- 5d Checking the reviewer (gpt-6.2-sol, 3 min, read-only, own harness, 50 documents against a reference parser): claim 1 confirmed, the finding 6 test demands behavior the reference does not show. Verdict: keep the revert (R) and delete that test.
- The reviewer's "21 of 21" did not hold up as a general claim: on GPT's 50 documents R matches 45, Codex's fix A also 45, Grok's fix B 36. R misses five shapes (a blockquote that ends a list fence; a fence opened on a line with two container markers); A gets three of those right but treats outdented text as code in others.
- So the second model family confirmed the decision and corrected the size of the claim. Every agent's number so far had been right in direction and too confident in size.
- Lead action: revert merged to master; the test author deletes the wrong test; the five misses go into the README as known gaps.
- 5e Wrong test deleted by its file's owner (Grok, 24 s). Checked by the lead: 51 tests, 51 pass on master.

## Totals
About 2 h 15 min of wall clock from the first research dispatch to the final state. Agents: claude-opus-5 (research, review, spec, judging), gpt-6.2-sol (research, code, spec review, check of the reviewer), grok-4.7 (tests, spec review, competing fix). The user made three decisions: stop the review loop after round 3, run the competition, take the revert after a cross-check.
