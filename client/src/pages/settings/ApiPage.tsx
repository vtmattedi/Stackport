import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Button } from "../../components/ui/button";
import { ConnectClient } from "./api/ConnectClient";
import { LiveStatus } from "./api/LiveStatus";
import { NewToken, type TokenPurpose } from "./api/NewToken";
import { Tokens } from "./api/Tokens";
import { ToolReference } from "./api/ToolReference";
import parts from "./parts.module.scss";

/** Settings > API, MCP and live status: connect an assistant, see who has access, offer live status. */
export default function ApiPage() {
  const [params, setParams] = useSearchParams();
  const [making, setMaking] = useState<TokenPurpose | null>(null);
  function set(key: string, value: string | null) {
    setParams((current) => {
      const next = new URLSearchParams(current);
      if (value) next.set(key, value); else next.delete(key);
      return next;
    }, { replace: true });
  }
  return (
    <div className={parts.page}>
      <ConnectClient endpoint={`${window.location.origin}/mcp`} client={params.get("client") === "codex" ? "codex" : "claude"} onClientChange={(client) => set("client", client === "codex" ? client : null)} onNewToken={() => setMaking("tools")} />
      <Tokens onNew={() => setMaking("tools")} />
      <LiveStatus onNewToken={() => setMaking("status")} />
      <div><Button type="button" variant="outline" onClick={() => set("view", "tools")}>See what an assistant can do</Button></div>
      {making && <NewToken initialPurpose={making} onClose={() => setMaking(null)} />}
      {params.get("view") === "tools" && <ToolReference onClose={() => set("view", null)} />}
    </div>
  );
}
