# Stackport repository workflow

Carry requests through implementation, review, fixes, and verification. Push the branch, open or update its PR, and resolve check failures within scope. Report the PR and its check status to the maintainer.

The maintainer reviews and merges every PR, including generated release PRs. Leave PRs open for that handoff and keep auto-merge disabled. After a release PR is merged, follow the publishing workflow and verify its outcome. See [Stackport release operations](docs/operations/releases.md) for release PR recovery.

When asked to publish a specific version, dispatch Promote on `main` with that version, confirm the generated PR carries it, and follow the same review handoff. A version like `1.29` means `1.29.0`.
