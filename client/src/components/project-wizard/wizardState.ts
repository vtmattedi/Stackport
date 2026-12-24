import { ApiError } from "../../api/client";
import type { ComposeEnvFileRef, DeployTrigger, GitHubBranch, Instance, ProjectEnvFile } from "../../api/types";
import { emptyClassification, type ClassificationDraft } from "../../lib/projectClassification";

export type Stage = "source" | "configure" | "deploy";
export type StageStatus = "idle" | "running" | "success" | "failed";
export type Source = "github" | "upload";
export type DeployStepId = "checkout" | "settings" | "compose" | "domain" | "ssl" | "finish";

export const TRIGGERS: { value: DeployTrigger; label: string; hint: string }[] = [
  { value: "webhook", label: "Right away", hint: "GitHub tells Stackport about every push." },
  { value: "poller", label: "On a timer", hint: "Stackport looks for new commits by itself." },
  { value: "manual", label: "Never", hint: "New commits wait until you press Deploy." },
];

export const LOG_LIMIT = 120_000;

export interface SupportFile {
  file: File | null;
  path: string;
}

export interface WizardState {
  stage: Stage;
  source: Source;
  name: string;
  nameEdited: boolean;
  groupName: string;
  classification: ClassificationDraft;
  repo: string;
  credentialId: number | null;
  /** How the repository is reached: with a token, or through the GitHub App. */
  authMode: "token" | "app";
  appRepo: { installationId: number; repositoryId: number } | null;
  composeUpload: File | null;
  supportFiles: SupportFile[];
  project: Instance | null;
  fetchStatus: StageStatus;
  fetchLog: string;
  branches: GitHubBranch[];
  loadingBranches: boolean;
  branchesError: string;
  branch: string;
  checkedOutBranch: string;
  trigger: DeployTrigger;
  webhookAvailable: boolean;
  composeFile: string;
  envFiles: ProjectEnvFile[];
  envRefs: ComposeEnvFileRef[];
  envEditorPath: string | null | undefined;
  /** The hostname is a label on a base domain (Domains), or `@` for the bare domain. */
  domainLabel: string;
  domainBaseId: number | null;
  ingress: string;
  useSsl: boolean;
  sslReady: boolean;
  steps: Record<DeployStepId, StageStatus>;
  deployLog: string;
  finished: boolean;
  error: string;
}

export const IDLE_STEPS: Record<DeployStepId, StageStatus> = { checkout: "idle", settings: "idle", compose: "idle", domain: "idle", ssl: "idle", finish: "idle" };

export const INITIAL: WizardState = {
  stage: "source",
  source: "github",
  name: "",
  nameEdited: false,
  groupName: "",
  classification: emptyClassification,
  repo: "",
  credentialId: null,
  authMode: "token",
  appRepo: null,
  composeUpload: null,
  supportFiles: [],
  project: null,
  fetchStatus: "idle",
  fetchLog: "",
  branches: [],
  loadingBranches: false,
  branchesError: "",
  branch: "",
  checkedOutBranch: "",
  trigger: "poller",
  webhookAvailable: false,
  composeFile: "",
  envFiles: [],
  envRefs: [],
  envEditorPath: null,
  domainLabel: "",
  domainBaseId: null,
  ingress: "",
  useSsl: true,
  sslReady: false,
  steps: IDLE_STEPS,
  deployLog: "",
  finished: false,
  error: "",
};

export type Patch = Partial<WizardState> | ((state: WizardState) => Partial<WizardState>);
export type SavedConfiguration = Pick<WizardState, "branch" | "composeFile" | "trigger" | "domainLabel" | "domainBaseId" | "ingress" | "useSsl">;

export function draftKey(project: Instance) {
  return `project-setup:${project.id}:${project.createdAt}`;
}

export function readDraftConfiguration(project: Instance): Partial<SavedConfiguration> {
  try {
    const raw = sessionStorage.getItem(draftKey(project));
    const draft: SavedConfiguration | null = raw ? JSON.parse(raw) : null;
    if (draft && typeof draft.branch === "string" && typeof draft.composeFile === "string" &&
      typeof draft.domainLabel === "string" && typeof draft.ingress === "string" && typeof draft.useSsl === "boolean" &&
      (draft.domainBaseId === null || Number.isSafeInteger(draft.domainBaseId)) &&
      TRIGGERS.some(({ value }) => value === draft.trigger)) return draft;
  } catch { /* Setup can continue without browser storage. */ }
  return {};
}

export function reducer(state: WizardState, patch: Patch): WizardState {
  return { ...state, ...(typeof patch === "function" ? patch(state) : patch) };
}

/** "owner/repo", "https://github.com/owner/repo(.git)" → "repo". */
export function nameFromRepo(repo: string): string {
  const match = repo.trim().replace(/\.git$/, "").match(/([^/\s]+)\/?$/);
  return match ? match[1] : "";
}

export function errorMessage(err: unknown, fallback: string): string {
  return err instanceof ApiError ? err.message : err instanceof Error ? err.message : fallback;
}
