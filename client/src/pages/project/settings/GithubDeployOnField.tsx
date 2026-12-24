import { useState } from "react";
import { AppSelect } from "../../../components/AppSelect";
import { Field } from "../../../components/ui/field";
import { api, ApiError } from "../../../api/client";
import type { Instance } from "../../../api/types";
import { notify } from "../../../lib/notify";

/** What makes one instance deploy when its repository uses the GitHub App. The access mode itself belongs to the project. */
export function GithubDeployOnField({ instance, setInstance }: { instance: Instance; setInstance: (next: Instance) => void }) {
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState("");
  if (instance.githubAuthMode !== "app") return null;

  async function choose(mode: "push" | "ci" | "release") {
    setSaving(true);
    setProblem("");
    try {
      const result = await api.setProjectGithubDeployOn(instance.id, mode);
      setInstance({ ...instance, githubDeployOn: result.githubDeployOn });
      notify.success("Saved.");
    } catch (err) {
      setProblem(err instanceof ApiError ? err.message : "Could not change what makes this instance deploy");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Field
      label="Deploy when"
      hint={
        instance.githubDeployOn === "ci" ? "A push is held while its checks run. It deploys when they pass; if one fails, it does not, and you are told. A repository with no checks deploys after five minutes."
          : instance.githubDeployOn === "release" ? "Pushes are ignored. A published release (not a draft or prerelease) deploys the commit its tag points at."
            : "Every push to the instance's branch deploys."
      }
      error={problem || undefined}
    >
      <AppSelect
        value={instance.githubDeployOn}
        disabled={saving}
        onValueChange={(value) => void choose(value as "push" | "ci" | "release")}
        options={[
          { value: "push", label: "a commit is pushed to the branch" },
          { value: "ci", label: "a pushed commit's checks pass" },
          { value: "release", label: "a release is published" },
        ]}
        triggerClassName="max-w-sm"
      />
    </Field>
  );
}
