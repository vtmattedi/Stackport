import { useState } from "react";
import { Copy, Plug } from "lucide-react";
import { Link } from "react-router-dom";
import { Button } from "../../components/ui/button";
import { Stack } from "../../components/ui/stack";
import { Hint, Prose } from "../../components/ui/text";
import { copyText } from "../../components/ApiTokenRow";
import mcp from "./McpSection.module.scss";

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

function Choice<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { value: T; label: string }[]; onChange: (value: T) => void }) {
  return (
    <div className={mcp.filters} role="group" aria-label={label}>
      <span className={mcp.choiceLabel}>{label}</span>
      {options.map((option) => (
        <button key={option.value} type="button" className={mcp.filter} aria-pressed={value === option.value} onClick={() => onChange(option.value)}>{option.label}</button>
      ))}
    </div>
  );
}

/** How to add this server to Claude Code and Codex, at each level they support. */
export function McpConnect({ endpoint, client, onClientChange, accessHref }: {
  endpoint: string;
  client: McpClient;
  onClientChange: (client: McpClient) => void;
  accessHref: string;
}) {
  const [level, setLevel] = useState<Level>("local");
  const [auth, setAuth] = useState<Auth>("oauth");

  const levels = LEVELS[client];
  const activeLevel = levels.find((option) => option.value === level) ?? levels[0]!;
  const snippet = connectSnippet(client, activeLevel.value, auth, endpoint);
  const insecure = auth === "oauth" && endpoint.startsWith("http://") && !/^http:\/\/(localhost|127\.0\.0\.1)/.test(endpoint);

  function pickClient(next: McpClient) {
    onClientChange(next);
    if (!LEVELS[next].some((option) => option.value === level)) setLevel(LEVELS[next][0]!.value);
  }

  return (
    <div className="card mb-0!">
      <div className="card-title"><Plug size={13} />Connect a client</div>
      <Stack gap={4}>
        <Prose>Choose where your client loads Stackport. Choose its permissions when you approve OAuth or create an API token.</Prose>
        <Choice label="Client" value={client} options={CLIENTS} onChange={pickClient} />
        <Choice label="Configuration location" value={activeLevel.value} options={levels} onChange={setLevel} />
        <Hint>{activeLevel.where}</Hint>
        <Choice label="Authentication" value={auth} options={[{ value: "oauth", label: "OAuth (browser)" }, { value: "token", label: "API token" }]} onChange={setAuth} />
        <pre className="output-block whitespace-pre-wrap wrap-anywhere text-xs">{snippet.text}</pre>
        <Hint>{snippet.steps}</Hint>
        {insecure && <Hint>OAuth needs Stackport to be reached over HTTPS. Use an API token until the admin hostname has a certificate.</Hint>}
        <div className="form-actions">
          <Button type="button" variant="outline" size="sm" onClick={() => void copyText(snippet.text, "Setup snippet")}><Copy size={13} />Copy setup</Button>
          {auth === "token" && <Button asChild variant="secondary" size="sm"><Link to={accessHref}>Manage access</Link></Button>}
        </div>
      </Stack>
    </div>
  );
}
