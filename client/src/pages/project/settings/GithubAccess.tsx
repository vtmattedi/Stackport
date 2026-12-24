import { useState } from "react";
import { Link } from "react-router-dom";
import { api, ApiError } from "../../../api/client";
import { Button } from "../../../components/ui/button";
import { Hint } from "../../../components/ui/text";
import { useSystemActions } from "../../../context/SystemContext";
import { notify } from "../../../lib/notify";
import { useProjectPage } from "../ProjectContext";
import { ActionRow } from "./parts";

/** How this project reaches GitHub: with a token, or through the GitHub App. Moving to the App first proves, with a
 *  real call, that it can read the repository, and keeps the token so moving back loses nothing. */
export function GithubAccess() {
  const { project } = useProjectPage();
  const { refreshProjects } = useSystemActions();
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState("");
  if (project.sourceType !== "github" || !project.githubRepo) return null;
  const usesApp = project.githubAuthMode === "app";

  async function move(mode: "app" | "token") {
    setSaving(true);
    setProblem("");
    try {
      await api.setProjectGithubAuth(project.id, { mode });
      refreshProjects();
      notify.success(mode === "app" ? "This project now uses the GitHub App." : "This project uses its token again.");
    } catch (err) {
      setProblem(err instanceof ApiError ? err.message : "Could not change how this project reaches GitHub");
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <ActionRow title={usesApp ? "Connected through the GitHub App" : project.githubCredentialId === null ? "Connected without a token" : "Connected with a token"}
        hint={usesApp ? <>If the App loses access to the repository, deploys fail with a message. It is set up under <Link className="ext-link" to="/settings/git">Git</Link>.</>
          : "The GitHub App uses short-lived tokens that Stackport asks for itself. You can come back to this later."}>
        <Button type="button" variant="outline" disabled={saving} onClick={() => void move(usesApp ? "token" : "app")}>{usesApp ? "Use the token again" : "Use the GitHub App"}</Button>
      </ActionRow>
      {problem && <Hint role="alert" className="text-destructive">{problem}</Hint>}
    </>
  );
}
