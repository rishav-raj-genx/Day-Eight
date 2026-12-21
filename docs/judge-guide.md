# Try Day Eight in Jira

Find the first case where the old and new rules disagree. This is a native Jira Cloud issue panel. It computes a missing check from explicit rules and historical observations. It does not run your application, edit Jira descriptions or post comments.

## Install and open

Use the private installation URL supplied with the entry. A Jira site administrator installs the shared production app on an authorized Jira Cloud site. Sign in as a user who can browse the synthetic test issue. Edit Issues permission is required to record or reset app reviews; read-only viewers can inspect evidence. Grant the requested Jira consent if prompted.

Only Jira is required: no paid AI, external vendor, custom field, workflow or test credentials. The app requests `read:jira-work` for user-scoped issue/permission reads and `storage:app` for Forge-hosted review records. Open a synthetic issue, choose **View app actions → Day Eight**, and use the panel labeled **Day Eight**. A developer installation may additionally show **Day Eight DEV**; judges should use production after release verification.

## First result · aim for 90 seconds after installation

1. In the normal Jira description editor paste the first block below, save, then choose **Refresh from Jira** in Day Eight. You should see two rules with **No baseline**. Copy controls reveal selectable text; use your system copy command.
2. Under RET enter evidence reference `SYNTHETIC-RET`. In Observed examples enter `7=true` and `31=false` on separate lines. Choose **Approve baseline with these observations**. These are illustrative synthetic observations; use real recorded outcomes for real reviews.
3. Under SHIP enter `SYNTHETIC-SHIP` and `5000=true`, then approve its baseline.
4. Edit only RET's `7` to `30` in the Jira editor, save, and refresh the panel. Expect **1 rule changed · 1 unchanged**, **Try day 8**, days **8–30 inclusive**, **23** changed inputs, old **false**, current **true**, and **0 of 2** prior examples distinguishing. SHIP retains its review.
5. Inspect **Copy review note**, **Copy JSON test vector** and the Given/When/Then case. Historical checks remain labeled as historical. Independently test input 8 in your demonstration implementation; explicitly select the actual observed result and a short evidence ID, then **Record check**. After the refresh, re-enter the short evidence reference. If the recorded result is true, **Confirm and approve this rule only** becomes available. A false result leaves the review open. Confirmation updates RET only.

```text
Acceptance checks
RET | Refund allowed | age_days <= 7
SHIP | Free shipping | basket_cents >= 5000
End checks
```

The clock target is a guide, not a measured speed claim. The local independent example service and adapter are described in [examples/refund-policy](../examples/refund-policy/README.md); `pnpm test` executes its old-fails/new-passes check.

## Try another boundary

Use a second synthetic issue and this block. Approve a baseline using explicit synthetic observations `7999=true` and `8001=false`. Edit `<` to `<=` and refresh: exactly **8000** changes from false to true. Alternatively change `< 8000` to `<= 7999`: no distinguishing input exists in the supported domain. Choose another threshold to check that the result follows your data. Duplicate IDs, a renamed outcome or a changed unit require repair or deliberate review, rather than an invented test.

```text
Acceptance checks
BAG | Carry-on permitted | weight_grams < 8000
End checks
```

## Format and recovery

Use one section with those exact delimiters and one rule per paragraph or simple list item. Keep the outcome label to 1–80 characters after trimming surrounding whitespace. A row has `ID | Outcome label | variable_with_unit comparator integer`. Use 1–12 unique uppercase IDs and whole inputs/thresholds 0–1,000,000. Supported comparisons: `< <= > >= == !=`; unambiguous Unicode inequalities also work. True means the named outcome applies. Money uses cents. Fractions, negatives, compounds, tables, links and unsupported inline content need repair; do not paste code for execution. The authoring helper builds a line for you to paste through Jira's normal editor.

If the panel has no issue context, return to an accessible issue and reopen it; it cannot review from a dashboard or arbitrary URL. Refresh manually after edits if host events are unavailable. On access, consent, network or rate-limit failure, resolve the named error and retry. Missing fields and invalid/missing sections withhold comparisons and retain saved evidence. Do not interpret zero changed rules on an unavailable section as approval. Stale saves require a reload and new observation. Observations from a different predicate cannot approve the current rule, even if its answer happens to match. No operation elevates to app authority to bypass a denied Jira read.

To start again, use **Reset synthetic review data** on the test issue, tick the explicit confirmation, then **Reset this issue's reviews**. Edit Issues permission is rechecked server-side. This advances the issue's generation and invalidates older forms without deleting the Jira issue. It hides earlier app reviews; it is not permanent erasure. **Try sample locally** is visibly synthetic and nonpersistent, with no review mutation controls. **Leave sample** restores real issue reads.

## Privacy, retention and limits

Forge storage contains bounded rule snapshots, fingerprints, revisions, numeric observations, short evidence IDs, server times and the opaque reviewer account ID. Anyone currently authorized to browse the issue can read its saved review evidence. Records are scoped to the installation, environment and immutable numeric issue ID. Do not put customer data, URLs, secrets or personal details in evidence references; use plain IDs such as `QA-17`. Full descriptions, attachments and API responses are not persisted. No external backend, model call, analytics or arbitrary URL fetching is used by application logic.

Earlier generations/revisions remain until storage is removed through supported lifecycle or operator handling; there is no automatic time-based expiry or in-panel permanent-erasure guarantee. Each generation has 32 registration slots and up to 64 revisions per rule. Removing a rule preserves its registration so its review remains visible. Once all slots are in use, new IDs cannot be approved. Use a fresh issue for additional rules. Existing registered rules remain reviewable up to their revision limit. There are at most 32 generations and eight observations per rule. A logical reset is appropriate only for disposable synthetic evidence.

One witness proves one difference. A direction check does not validate every input, interval or product behavior. Changed requirements make old evidence historical. Concurrency is guarded in storage, but Jira and Forge do not share a transaction; reconciliation can show unknown/outdated results. See [evaluation](evaluation.md) for tested claims and explicit limits.

Installation troubleshooting: use a Jira site where you are an administrator, the provided sharing URL and the production panel; refresh after consent. An installation screen alone is not independent-install proof. If sharing or the named production version is unavailable, report that blocker rather than using a developer credential or local preview.

No optional bonus is selected: the release is the tested Jira core. The MCP integration was deliberately skipped because a supported client, account entitlements and a real access-denial demonstration were not verified within the optional scope.

## Source and attribution

Original Day Eight logic and documentation are MIT licensed; see [LICENSE](../LICENSE). The project began with the Atlassian Forge issue-panel scaffold and uses Atlassian UI Kit and SDK packages under their respective licenses and terms. Developed by Rishav Raj with Codex assistance. No claim of global novelty or guaranteed defect detection is made.
