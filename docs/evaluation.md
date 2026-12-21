# Evaluation · 16 December 2026

Synthetic, independently labeled cases in [evaluation/cases.json](evaluation/cases.json) were frozen before executing the E1 suite. Reproduce with `pnpm test` and `pnpm typecheck`. Evaluation starts from Phase D revision `2ff8d95a4ae7b9e06b9d2b1bf8f05916df80e134` with the E changes in the commit containing this report. The exact frozen release SHA is recorded privately in `.day-eight/release.md` after commit.

## Same-edit comparison

The comparison set is the 12 predicate pairs in the case file plus one two-row permutation. All 13 edit descriptions change text; 9 change behavior and 4 preserve it. The alert baselines are deliberately simple defined strategies, not measurements of another product: “issue update” alerts for every edited description; “text diff” alerts whenever the description string changes. Neither strategy computes a concrete witness.

| Strategy | Changed cases with a valid computed witness (of 9) | Alerts on preserving edits (of 4) | Incorrect all-clear on changed cases |
| --- | ---: | ---: | ---: |
| General issue update | 0 | 4 | 0 |
| Simple textual diff | 0 | 4 | 0 |
| Day Eight | 9 | 0 | 0 |

Day Eight returns the exact labeled inclusive ranges for 12/12 predicate pairs, and keeps both reordered rules equivalent. “Equivalent” applies only over whole integers 0–1,000,000 and preserves the earlier expression; it is not an assertion about application behavior. The equality and inequality cases each require witnesses in both directions.

A separate relation-sign truth table enumerates every input 0–8 for 2,916 operator/threshold pairs (six operators, nine thresholds on each side). Exact expanded intervals and claimed directions agree with the independent oracle in 2,916/2,916 pairs. It does not call the production predicate evaluator. The earlier B2 test also runs, but its shared evaluator is not counted as independent evidence.

## Withheld and operational cases

Five additional edited descriptions correctly withhold a behavioral all-clear: duplicate ID and compound syntax → Unavailable; removing RET from an otherwise valid section → Removed; renamed unit → Check meaning; removing the whole section → Unavailable. These are separate from the 13 comparable edits and are not counted as genuine numerical changes. No unresolved case in this compact set is reported as green.

| Condition | Observed result | Evidence level |
| --- | --- | --- |
| Missing description/updated field | Incomplete-read error; no empty-rule inference | Pure response decoder |
| Failed Jira read | No rule values, no KVS reads | Mock Jira/KVS service test |
| Unknown edit permission | Read-only panel; save denied | Mock service test |
| Denied issue read | No cached evidence returned | Mock service test |
| Stale writer after Jira edit | stale_conflict | Mock service test |
| Two same-revision reviewers | Exactly one ok, one stale_conflict | In-memory atomic-write simulation |
| Replayed winner | idempotent | Mock service test |
| Jira changes after write | Outdated comparison on reconciliation | Mock service test |
| Prior observations 7=true, 31=false | Zero distinguishing examples | Domain test |
| Add historical 8=false | One distinguishing example; remains old revision | Domain test |
| Unknown observation / contradiction | Unknown / mismatch, not fresh success | Domain test |

E1 uncovered and fixed three failures. A new regression reproduced stale evidence allowing approval after a second predicate edit (expected false readiness, got true); binding observations to the exact rule digest now rejects that approval, including records created before digest binding. Two further failures were identified by source inspection: omitted REST fields previously defaulted to null, and an absent rule section previously reported saved rules as removed. Regression tests now require unavailable results. Semantic fingerprints now preserve case in labels, matching comparison and stale-write semantics. E2 also adds an explicit, permission-checked synthetic reset control for the existing generation service.

## Controlled application result and limits

The independent refund demonstration implementations both pass 7=true and 31=false. Passing the exported day-8 vector to the fixed adapter makes the seven-day implementation fail the new true expectation, and the thirty-day implementation pass. This executes local demonstration code, not a customer application. Saved Jira observations are human-reported evidence.

23 named tests pass, including parser, presentation, export, service authorization, concurrency simulation and the real sample adapter. This is a compact regression set, not a production security audit or a user study. No time-saving, field-denied real-account, real multi-user race, independent external-install or full-domain application correctness claim is made. See the private release record for live-site proof and remaining release checks.

## Maintenance checks · 21 December 2026

The original 23 tests above are unchanged. Three additional regression tests cover two limits that the earlier evaluation missed.

- The authoring helper now accepts a trimmed 80-character outcome and rejects 81 characters before generating a line.
- With 31 registrations, two different IDs compete for the last slot. Exactly one approval succeeds. The other reports capacity, retains no baseline, and can be retried without overwriting the winner. All 32 approved IDs remain visible on removal.
- Concurrent registration of 12 IDs twice consumes only 12 slots. The remaining 20 slots are available. A full generation still recognizes existing IDs and a fresh generation can accept a new ID.

Storage contention is simulated using the in-memory KVS port. The fix prevents new unregistered baselines. It does not reconstruct IDs missing from a previous registry. If an older review is absent from the removed list, restore the original row with its exact ID to inspect the saved snapshot before making a new decision.
