import { Navigate, useSearchParams } from "react-router-dom";
import { CommitChecks } from "./git/CommitChecks";
import { GithubApp } from "./git/GithubApp";
import parts from "./parts.module.scss";

/** Settings > Git: the GitHub App, the accounts it reaches, and how often Stackport looks for new commits itself. */
export default function GitPage() {
  const [params] = useSearchParams();
  const project = params.get("project");
  if (params.get("view") === "deliveries") return <Navigate to={`/activity/github${project ? `?project=${project}` : ""}`} replace />;
  return <div className={parts.page}><GithubApp /><CommitChecks /></div>;
}
