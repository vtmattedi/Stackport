# Stackport releases

The release catalog starts at `v1.8.0`. Published versions have a GitHub Release and a tag that identifies the commit tested by CI. Enable immutable releases in the GitHub repository settings to lock published tags. GitHub Release notes list the changes in each version.

## Development and promotion

Ordinary change PRs keep the current package version. The Promote workflow generates a version PR on `release/next` after changes land on `main`. It reads the release level from Conventional Commit messages since the last promotion. Features receive a minor release, breaking changes receive a major release, and other changes receive a patch. Keep Conventional Commit titles in the squash commit message to preserve their classification.

A maintainer reviews and merges each PR, including the generated release PR. The release workflow prepares the branch and opens or updates the PR. Set the optional `STACKPORT_RELEASE_TOKEN` with repository Contents and Pull requests write access to let PR checks start automatically. If the workflow uses the default GitHub token, the repository must allow GitHub Actions to create PRs, and GitHub may require approval to start their checks.

If Promote pushed `release/next` but GitHub blocked PR creation, use an authenticated account with PR access. Compare `origin/main...origin/release/next` to confirm the branch contains only the version update. Find or open the PR from `release/next` into `main`, then check it with `gh pr checks <number>`. If the branch is stale, rerun Promote on `main` before opening the PR. Leave review and merge to the maintainer.

To request a specific version, run **Promote** on `main` with the `version` input. For example, `gh workflow run promote.yml --ref main -f version=1.29` prepares `v1.29.0`. The request must meet the minimum version calculated from the included commits. Later pushes to `main` keep the requested version as long as it still meets that minimum. Open or update the generated PR and hand it to the maintainer for merge.

Promotion checks the version against the changes included in the actual release merge. If changes landed after the release PR was generated and require a higher version, the workflow prepares a corrected release PR using the previous `stable` version as its baseline. A valid release merge is tested against the previous `stable` commit. After CI and the upgrade tests pass, the workflow verifies the GitHub release tag, records the version in the catalog, and advances `stable` for older clients. The catalog is on the `release-catalog` branch and is maintained by the publishing and withdrawal workflows. A publication can be retried for the same tagged commit. Configure branch and tag rules so release metadata and tags can only be changed by the intended maintainers and workflows.

## Choose or withdraw a version

In **Server → Updates and power**, review a published forward update and select its version before installing. The host verifies the current catalog and exact tag commit before staging, and checks availability again before the swap. Command-line operators can run `sudo stackport update --version v1.8.0`. Hosts configured to follow a custom branch keep their branch update workflow.

A fresh install on the official stable channel selects the newest available release from the catalog. If every release is withdrawn, the installer stops before checking out a version. Rerunning the installer on an existing host requires an available release in its forward Git history.

To remove a dangerous release from the picker and automatic target selection, run **Withdraw Stackport release** in GitHub Actions with its tag and a reason. This records the withdrawal in the catalog and marks the GitHub Release as a prerelease. The original tag, release notes and commit history remain accessible. The picker displays a warning if the withdrawn version is already installed. Publish a safe successor promptly when a withdrawn release is still the legacy `stable` tip, since older clients follow that branch until they receive catalog support.

## Update notices

Stackport checks the release catalog about a minute after it starts and every two hours after that. When a newer release exists, every page shows a notice that links to **Server → Updates and power**, where you can install it or pick another version. You can dismiss it for that version. If the installed release is withdrawn, the notice turns red, says the version is not suited for use and asks you to update; it stays until you move off that release. A failed check keeps the last good result, so a network error does not hide a withdrawal.

## Install an older version

Releases from **v1.12.0** on can be installed over a newer one. Migration 046 (v1.12.0) is the last that rewrote the database schema, and every later migration only adds, so any release from v1.12.0 on can read a database a newer one migrated. Older releases cannot, so they are never offered.

In **Server → Updates and power**, open **Go back to an older version**, choose a published, non-withdrawn release older than the installed one, and review the downgrade. Command-line operators run `sudo stackport update --version v1.12.0 --allow-downgrade`. The flag is required, a version is required with it, and the target must be an ancestor of the installed commit. The host takes the usual database backup first, stages and verifies the target, and restores the installed version if the older one fails its health checks. Settings that only a newer version understands are ignored until you update again.

If the installed release is withdrawn, update to a newer release or go back to an older one.

For recovery, `sudo stackport rollback` restores the local previous version. If it cannot use the current database, the updater can restore the snapshot taken before the version change. That can discard database changes made after the snapshot.
