import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { api, ApiError } from "../../api/client";
import type { GithubRepositoryInspection, ProjectView } from "../../api/types";
import { Combobox, type ComboboxOption } from "../Combobox";
import { Badge } from "../ui/badge";
import { Field } from "../ui/field";
import styles from "./NewProjectWizard.module.scss";
import type { AppRepository, GithubRepositories } from "./useGithubRepositories";

export interface AppRepositoryChoice { installationId: number; repositoryId: number; fullName: string }

const key = (repository: { installationId: number; repositoryId: number }): string => `${repository.installationId}:${repository.repositoryId}`;

/** What the chosen repository holds on its default branch, read from GitHub before anything is cloned: Compose files and the variables a
 *  .env.example asks for. It is information, not a gate: the branch can be changed in the next step. */
function RepositoryCheck({ repository }: { repository: AppRepository }) {
  const [result, setResult] = useState<{ inspection: GithubRepositoryInspection } | { error: string } | null>(null);
  const branch = repository.defaultBranch;

  useEffect(() => {
    setResult(null);
    if (!branch) return;
    let live = true;
    api.inspectGithubRepository(repository.installationId, repository.repositoryId, branch)
      .then((inspection) => { if (live) setResult({ inspection }); })
      .catch((err: unknown) => { if (live) setResult({ error: err instanceof ApiError ? err.message : "Could not look inside the repository." }); });
    return () => { live = false; };
  }, [repository.installationId, repository.repositoryId, branch]);

  if (!branch) return <p className={styles.warning}>This repository is empty. Push something to it first.</p>;
  if (!result) return <p className={styles.note}>Looking inside…</p>;
  if ("error" in result) return <p className={styles.warning}>{result.error} You can continue; the files are checked when they are fetched.</p>;
  const { composeFiles, envVariableNames, truncated } = result.inspection;
  if (composeFiles.length === 0) return <p className={styles.warning}>There is no Compose file on {branch}{truncated ? ", as far as GitHub's shortened list shows" : ""}. Choose another repository, or another branch in the next step.</p>;
  return <p className={styles.note}>Found {composeFiles.slice(0, 3).join(", ")}{composeFiles.length > 3 && ` and ${composeFiles.length - 3} more`} on {branch}{envVariableNames.length > 0 && `. It asks for ${envVariableNames.length} ${envVariableNames.length === 1 ? "variable" : "variables"}`}.</p>;
}

/** Picks one of the repositories the GitHub App can use: every account it is installed on, searchable, with what each repository is and
 *  whether it is already a project. Binds the new project to the repository by id, so no token is typed or stored. */
export function GithubRepositoryField({ github, projects, value, onChange, disabled }: {
  github: GithubRepositories;
  projects: readonly Pick<ProjectView, "githubAuthMode" | "githubRepo" | "name">[];
  value: { installationId: number; repositoryId: number } | null;
  onChange: (choice: AppRepositoryChoice | null) => void;
  disabled?: boolean;
}) {
  const accounts = useMemo(() => new Map((github.settings?.installations ?? []).map((installation) => [installation.installationId, installation.accountLogin])), [github.settings]);
  const usedBy = useMemo(() => new Map(projects.filter((project) => project.githubAuthMode === "app" && project.githubRepo).map((project) => [project.githubRepo!.toLowerCase(), project.name])), [projects]);

  const options: ComboboxOption[] = useMemo(() => github.repositories
    .filter((repository) => accounts.has(repository.installationId))
    .map((repository) => {
      const project = usedBy.get(repository.fullName.toLowerCase());
      return {
        value: key(repository),
        label: repository.fullName,
        description: project ? `Already the project ${project}` : repository.defaultBranch ? `Default branch ${repository.defaultBranch}` : "Empty repository",
        group: accounts.get(repository.installationId),
        badges: repository.isPrivate ? <Badge variant="outline">private</Badge> : undefined,
      };
    }), [github.repositories, accounts, usedBy]);

  const selected = value ? github.repositories.find((repository) => key(repository) === key(value)) ?? null : null;

  if (github.loading) return <p className={styles.note}>Reading your repositories…</p>;
  if (github.error) return <p className={styles.warning}>{github.error}</p>;

  return (
    <div className="grid gap-3">
      <Field label="Repository" htmlFor="wizard-repository" hint={<>Is one missing? Give the App access to it on GitHub, then refresh the account under <Link className="ext-link" to="/settings/git">Git</Link>.</>}>
        <Combobox
          id="wizard-repository"
          value={value ? key(value) : ""}
          onValueChange={(next) => {
            const repository = github.repositories.find((candidate) => key(candidate) === next);
            onChange(repository ? { installationId: repository.installationId, repositoryId: repository.repositoryId, fullName: repository.fullName } : null);
          }}
          options={options}
          placeholder="Choose a repository"
          searchPlaceholder="Search by owner or name"
          emptyText="No repository matches."
          disabled={disabled}
        />
      </Field>
      {selected && <RepositoryCheck repository={selected} />}
    </div>
  );
}
