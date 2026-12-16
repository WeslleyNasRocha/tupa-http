# Changesets

This repository uses [Changesets](https://github.com/changesets/changesets) to manage semantic versioning, `CHANGELOG.md` generation, and automated GitHub Releases.

## Adding a changeset

Run before opening a PR (or pushing to `main`):

```bash
bun run changeset
```

Pick the semver bump (`patch`, `minor`, or `major`) and write a concise summary of the change. When merged into `main`, the **Release** workflow opens or updates a **"chore: version packages"** PR that bumps `package.json` and updates `CHANGELOG.md`. Merging that PR automatically cuts the GitHub Release with the generated changelog notes, `.vsix`, and CLI bundle.
