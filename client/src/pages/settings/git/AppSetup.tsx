import { useState } from "react";
import { Loader } from "lucide-react";
import { Link } from "react-router-dom";
import { api } from "../../../api/client";
import type { GithubManifestStart, GithubSettings } from "../../../api/types";
import { Button } from "../../../components/ui/button";
import { Field } from "../../../components/ui/field";
import { Input } from "../../../components/ui/input";
import { notify } from "../../../lib/notify";
import settingsStyles from "../../project/settings/Settings.module.scss";
import { SwitchRow } from "../../project/settings/parts";
import { Group } from "../parts";

export const MODULE_LABEL: Record<string, { title: string; hint: string }> = {
  deployments: { title: "Show deploys on GitHub", hint: "Each deploy appears on the commit and the pull request." },
  ci: { title: "Wait for checks", hint: "Deploy a commit only after its checks pass." },
  releases: { title: "Deploy releases", hint: "Deploy when a release or tag is published." },
};

/** Posts the manifest the way GitHub's registration needs it: a form, with the manifest in a field. */
function submitManifest(start: GithubManifestStart): void {
  const form = document.createElement("form");
  form.method = "post";
  form.action = start.registrationUrl;
  const field = document.createElement("input");
  field.type = "hidden";
  field.name = "manifest";
  field.value = JSON.stringify(start.manifest);
  form.appendChild(field);
  document.body.appendChild(form);
  form.submit();
}

export function AppSetup({ settings }: { settings: GithubSettings }) {
  const { preflight } = settings;
  const [owner, setOwner] = useState("");
  const [isPublic, setIsPublic] = useState(false);
  const [modules, setModules] = useState<string[]>(settings.modules);
  const [busy, setBusy] = useState(false);

  async function register() {
    setBusy(true);
    try { submitManifest(await api.startGithubManifest({ modules, owner: owner.trim(), isPublic })); }
    catch (error) { notify.error(error, "GitHub"); setBusy(false); }
  }
  const off = busy || !preflight.ok;
  return (
    <Group id="connection" title="Connect GitHub" description={<>Creates a private GitHub App for this server. It reads the repositories you choose and hears about pushes. For a single repository, a <Link className="ext-link" to="/settings/credentials?add=github">token</Link> also works.</>}>
      <div className={settingsStyles.card}>
        {!preflight.ok && <div role="alert" className="grid gap-1 text-sm text-destructive">{preflight.problems.map((problem) => <p key={problem}>{problem}</p>)}</div>}
        <Field className="max-w-md" label="Organization" optional hint="Empty means your own account." htmlFor="github-owner"><Input id="github-owner" value={owner} disabled={off} placeholder="my-org" onChange={(event) => setOwner(event.target.value)} /></Field>
        {settings.modules.map((name) => <SwitchRow key={name} title={MODULE_LABEL[name]?.title ?? name} hint={MODULE_LABEL[name]?.hint} checked={modules.includes(name)} disabled={off} onChange={(on) => setModules(on ? [...modules, name] : modules.filter((module) => module !== name))} />)}
        <SwitchRow title="Let other accounts install it" hint="Only needed for repositories owned by someone else. They stay unusable until the owner is proved." checked={isPublic} disabled={off} onChange={setIsPublic} />
        <p className="text-sm text-[var(--dim)]">Anyone who can push to a repository you connect decides what runs on this server. Turning on more of these later means approving the App again.</p>
        <div><Button type="button" disabled={off} onClick={() => void register()}>{busy && <Loader size={14} className="spin" />}Continue on GitHub</Button></div>
      </div>
    </Group>
  );
}
