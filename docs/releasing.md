# Releasing Bug Pop

How this public repo is versioned and released, and how the hosted site
(the private `bug-pop-server` repo) picks up a release. Agreed with Mike on 2026-12-02.

## Version numbers

[Semantic versioning](https://semver.org/), written as `vMAJOR.MINOR.PATCH` in tags:

| Change | Example |
|---|---|
| A finished feature (one `staging/<feature>` branch merged into `main`) | 0.1.0 to 0.2.0 |
| A fix only | 0.2.0 to 0.2.1 |
| The original plan is complete (including the Leaderboard run) | 0.x to 1.0.0 |

The version lives in one place: `"version"` in the **root** `package.json`. The client build
reads it from there and shows it at the bottom of Settings, together with the commit it was
built from (for example "Version 0.2.0 (build 43ff6e2a)"), so a bug report can name the
exact build. The `packages/*/package.json` versions are not used and can stay as they are.

## Branches

The repo follows the feature-centric workflow:

- Nothing reaches `main` except through a pull request, merged with a **merge commit**
  (never squash or rebase).
- Each feature gets its own `staging/<feature>` branch from `main`. Small pull requests go
  into it. When the feature is finished, one pull request takes `staging/<feature>` into
  `main`.
- A feature that also needs the server uses the **same branch name** in `bug-pop-server`
  (for example `staging/leaderboards` in both repos).

## Making a release

1. On the feature's staging branch (before its pull request into `main` merges):
   - raise `"version"` in the root `package.json`;
   - add a section to the top of `CHANGELOG.md`: the version, the date, and what changed in
     plain words.
2. Merge the `staging/<feature>` pull request into `main` (merge commit).
3. Tag the merge commit on `main` and publish a GitHub Release from the tag, with the
   changelog section as its notes. In GitHub: **Releases**, **Draft a new release**,
   **Choose a tag**, type the new tag (like `v0.2.0`), target `main`, paste the notes,
   **Publish release**. Or from a terminal:

       git fetch origin main
       git tag -a v0.2.0 origin/main -m "Bug Pop 0.2.0"
       git push origin v0.2.0
       gh release create v0.2.0 --title "Bug Pop 0.2.0" --notes-file notes.md

   A tag is never moved or reused. A mistake gets a new patch release.

## How the hosted site uses a release

`bug-pop-server` builds the official site from this repo at the ref in its one-line
`client.lock` file:

- Its staging branches may point `client.lock` at any branch or commit here, including an
  unmerged `staging/<feature>` branch, to test a feature end to end.
- Its `main` (production) must point at a **release tag** (like `v0.2.0`). So when a change
  is ready to go live, this repo is released first, then the server's staging branch sets
  `client.lock` to the new tag and goes into the server's `main`.
