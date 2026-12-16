# Day Eight

Find the first case where the old and new rules disagree.

Native Forge UI Kit issue panel for Jira Cloud. Rules in a bounded Acceptance checks description block are compared with explicitly reviewed observations. The app computes missing checks; it does not execute your application or edit Jira content.

## Development

Use Node 24 LTS and pnpm. Install with `pnpm install --frozen-lockfile`, then run `pnpm typecheck` and `pnpm test`. Run `forge lint` and `forge deploy --non-interactive --environment development` from this app root using an authorized Forge CLI session. Forge bundles the native UI Kit resource during deployment; there is no separate frontend build command.

The UI lives in `src/frontend`, pure comparisons in `src/domain`, and user-scoped Jira access and Forge KVS reviews in `src/server`. Sample preview is nonpersistent and uses illustrative synthetic observations. Copy controls expose selectable text for the system copy command. The native range chart and exact interval table replace a custom SVG to comply with the UI Kit requirement.

Scopes: `read:jira-work` and `storage:app`. No external backend, model calls or analytics. Development and production deployments are separate.

Start with the [judge guide](docs/judge-guide.md) for installation, the two pasteable examples, recording observations and resetting synthetic reviews. The [evaluation](docs/evaluation.md) records exact tested claims and limits. No bonus integration is selected.

MIT licensed. Based on the Atlassian Forge issue-panel scaffold; developed by Rishav Raj with Codex assistance. See [LICENSE](LICENSE).
