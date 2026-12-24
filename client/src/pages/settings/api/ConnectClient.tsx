import { useState } from "react";
import { Copy, Plus } from "lucide-react";
import { AppSelect } from "../../../components/AppSelect";
import { Button } from "../../../components/ui/button";
import { Field } from "../../../components/ui/field";
import { Segmented } from "../../../components/ui/segmented";
import { copyText } from "../../../lib/copy";
import settings from "../../project/settings/Settings.module.scss";
import { Group } from "../parts";
import parts from "../parts.module.scss";

export type McpClient = "claude" | "codex";
type Level = "local" | "project" | "user";
type Auth = "oauth" | "token";

const CLIENTS: { value: McpClient; label: string }[] = [
  { value: "claude", label: "Claude Code" },
  { value: "codex", label: "Codex" },
];

const LEVELS: Record<McpClient, { value: Level; label: string; where: string }[]> = {
  claude: [
    { value: "local", label: "This project, just me", where: "Saved in ~/.claude.json for the current project on your machine." },
    { value: "project", label: "This project, shared", where: "Saved in the project's .mcp.json file. Each teammate signs in or sets their own token." },
    { value: "user", label: "All my projects", where: "Saved in ~/.claude.json and available in every project on your machine." },
  ],
  codex: [
    { value: "user", label: "All my projects", where: "Stored in ~/.codex/config.toml." },
    { value: "project", label: "This project", where: "Stored in .codex/config.toml inside the project. Codex reads it only for a project you have marked as trusted." },
  ],
};

const SERVER = "stackport";

/** The command or file contents that adds the server for one client at one level. A token is read from an environment variable, never written out. */
export function connectSnippet(client: McpClient, level: Level, auth: Auth, endpoint: string): { text: string; steps: string } {
  if (client === "claude") {
    const scope = level === "local" ? "" : ` --scope ${level}`;
    if (auth === "oauth") {
      return {
        text: `claude mcp add --transport http${scope} ${SERVER} ${endpoint}`,
        steps: "Then run /mcp inside Claude Code, choose stackport and Authenticate. Your browser opens the approval page.",
      };
    }
    return {
      text: `claude mcp add --transport http${scope} ${SERVER} ${endpoint} --header 'Authorization: Bearer \${STACKPORT_TOKEN}'`,
      steps: "Keep the single quotes when you run this command. Set STACKPORT_TOKEN in the environment that launches Claude Code.",
    };
  }
  if (auth === "oauth") {
    return level === "user"
      ? { text: `codex mcp add ${SERVER} --url ${endpoint}`, steps: "Approve access in your browser when prompted. To sign in or reconnect, run codex mcp login stackport." }
      : { text: `# .codex/config.toml\n[mcp_servers.${SERVER}]\nurl = "${endpoint}"`, steps: `Then run codex mcp login ${SERVER} from the project and approve in your browser.` };
  }
  return {
    text: `${level === "user" ? "# ~/.codex/config.toml" : "# .codex/config.toml"}\n[mcp_servers.${SERVER}]\nurl = "${endpoint}"\nbearer_token_env_var = "STACKPORT_TOKEN"`,
    steps: "Set STACKPORT_TOKEN in the environment that launches Codex. Add this block to the configuration file above.",
  };
}

/** How to add this server to Claude Code or Codex. */
export function ConnectClient({ endpoint, client, onClientChange, onNewToken }: {
  endpoint: string; client: McpClient; onClientChange: (client: McpClient) => void; onNewToken: () => void;
}) {
  const [level, setLevel] = useState<Level>("local");
  const [auth, setAuth] = useState<Auth>("oauth");
  const levels = LEVELS[client];
  const active = levels.find((option) => option.value === level) ?? levels[0]!;
  const snippet = connectSnippet(client, active.value, auth, endpoint);
  const insecure = auth === "oauth" && endpoint.startsWith("http://") && !/^http:\/\/(localhost|127\.0\.0\.1)/.test(endpoint);

  return (
    <Group id="connect" title="Connect a coding assistant" description="It can then look at your projects and, if you allow it, deploy and change them.">
      <div className={settings.card}>
        <div className="flex flex-wrap gap-3">
          <Segmented<McpClient> label="Assistant" value={client} options={CLIENTS} onChange={onClientChange} />
          <Segmented<Auth> label="How it signs in" value={auth} options={[{ value: "oauth", label: "Sign in with the browser" }, { value: "token", label: "Use a token" }]} onChange={setAuth} />
        </div>
        <Field className="max-w-md" label="Available in" htmlFor="connect-level" hint={active.where}><AppSelect id="connect-level" value={active.value} options={levels} onValueChange={(value) => setLevel(value as Level)} /></Field>
        <pre className={parts.snippet}>{snippet.text}</pre>
        <p className="text-sm text-[var(--dim)]">{snippet.steps}</p>
        {insecure && <p className="text-sm text-[var(--warning)]">Browser sign-in needs Stackport to have an HTTPS address. Use a token until then.</p>}
        <div className="flex flex-wrap gap-2">
          <Button type="button" onClick={() => void copyText(snippet.text, "Setup")}><Copy size={14} />Copy</Button>
          {auth === "token" && <Button type="button" variant="outline" onClick={onNewToken}><Plus size={15} />New token</Button>}
        </div>
      </div>
    </Group>
  );
}
