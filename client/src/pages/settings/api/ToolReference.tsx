import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../../../api/client";
import type { McpToolInfo } from "../../../api/types";
import { AppSelect } from "../../../components/AppSelect";
import { Input } from "../../../components/ui/input";
import { Panel } from "../../../components/ui/panel";
import parts from "../parts.module.scss";

const SCOPES: Record<McpToolInfo["scope"], string> = { read: "Read", write: "Change", logs: "Container logs", action_logs: "Deploy logs", dns_read: "Read DNS", dns_write: "Ask for DNS changes" };

/** The tools the endpoint really offers, read back from it. */
export function ToolReference({ onClose }: { onClose: () => void }) {
  const { data, error } = useQuery({ queryKey: ["mcp-tools"], queryFn: api.listMcpTools });
  const [search, setSearch] = useState("");
  const [scope, setScope] = useState("all");
  const tools = data?.tools ?? [];
  const needle = search.trim().toLowerCase();
  const shown = tools.filter((tool) => (scope === "all" || tool.scope === scope) && `${tool.name} ${tool.title} ${tool.description}`.toLowerCase().includes(needle));
  return (
    <Panel open size="wide" onOpenChange={(open) => { if (!open) onClose(); }} title="What an assistant can do" description="It sees only the tools its access allows.">
      <div className="grid gap-4">
        <div className="grid gap-2 sm:grid-cols-[1fr_220px]">
          <Input type="search" aria-label="Search tools" placeholder="Search" value={search} onChange={(event) => setSearch(event.target.value)} />
          <AppSelect ariaLabel="Access needed" value={scope} onValueChange={setScope} options={[{ value: "all", label: `All ${tools.length}` }, ...Object.entries(SCOPES).map(([value, label]) => ({ value, label }))]} />
        </div>
        <ul className={parts.list}>
          {!data ? <li className={parts.empty}>{error?.message ?? "Loading…"}</li> : shown.length === 0 && <li className={parts.empty}>No tool matches.</li>}
          {shown.map((tool) => (
            <li key={tool.name}><details>
              <summary className="flex min-h-12 cursor-pointer flex-wrap items-center gap-x-3 gap-y-0.5 px-4 py-2.5 text-[15px]">{tool.title}<span className="text-[13px] text-[var(--dim)]">{SCOPES[tool.scope]}{tool.twoStep && " · asks first"}</span></summary>
              <div className="grid gap-3 px-4 pb-4 text-sm">
                <code className="text-[13px] break-all">{tool.name}</code>
                <p className="text-[var(--dim)]">{tool.description}</p>
                {tool.parameters.length > 0 && <dl className="grid gap-2">{tool.parameters.map((param) => <div key={param.name}><dt><code className="text-[13px]">{param.name}</code> <span className="text-[13px] text-[var(--dim)]">{param.type}{param.required ? ", required" : ""}</span></dt><dd className="text-[var(--dim)]">{param.description}</dd></div>)}</dl>}
              </div>
            </details></li>
          ))}
        </ul>
      </div>
    </Panel>
  );
}
