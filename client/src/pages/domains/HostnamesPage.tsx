import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { api } from "../../api/client";
import { Hint } from "../../components/ui/text";
import { CertbotSection } from "./CertbotSection";

function daysLeft(expiresAt: string | null): string {
  if (!expiresAt) return "";
  const days = Math.ceil((Date.parse(expiresAt) - Date.now()) / 86_400_000);
  return days >= 0 ? `${days} day${days === 1 ? "" : "s"}` : `expired ${-days} day${days === -1 ? "" : "s"} ago`;
}

/** Domains > Hostnames: every project hostname with its route, then the certificates. */
export default function HostnamesPage() {
  const query = useQuery({ queryKey: ["hostnames"], queryFn: api.getHostnames });
  const hostnames = query.data?.hostnames ?? [];
  return (
    <>
      <section id="project-hostnames" tabIndex={-1} className="card mb-0!" aria-label="Project hostnames">
        <div className="card-title">Project hostnames</div>
        {query.error ? <Hint>{query.error.message}</Hint> : query.isPending ? <Hint>Loading hostnames…</Hint> : hostnames.length === 0 ? (
          <Hint>No project has a hostname yet.</Hint>
        ) : (
          <div className="table-wrap">
            <table role="table" className="record-table">
              <thead><tr><th>Hostname</th><th>Project</th><th>Route</th><th>SSL</th><th>Certificate</th></tr></thead>
              <tbody>
                {hostnames.map((host) => (
                  <tr key={host.id}>
                    <td className="mono">
                      {host.domain}
                      {host.alsoAnswers && <div className="muted-text">{host.alsoAnswers} redirects here</div>}
                      {!host.baseDomain && <div className="muted-text">not on a managed domain</div>}
                    </td>
                    <td data-label="Project"><Link className="ext-link" to={`/instances/${host.instanceId}/domains`}
                      aria-label={`Manage ${host.domain} for ${host.projectName}`}>{host.projectName}</Link></td>
                    <td data-label="Route" className="mono">{host.service ? `${host.service}:${host.containerPort}` : <span className="muted-text">pick a service</span>}</td>
                    <td data-label="SSL">{host.useSsl ? "on" : "off"}</td>
                    <td data-label="Certificate">{host.certificate ? `${host.certificate.status}${host.certificate.expiresAt ? `, ${daysLeft(host.certificate.expiresAt)}` : ""}` : "none"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <CertbotSection />
    </>
  );
}
