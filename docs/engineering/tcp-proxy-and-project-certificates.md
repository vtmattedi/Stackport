# TCP client addresses and managed project certificates

Implementation proposal for Stackport, based on `main` at `5545aba`.

### Operating the v1.6 implementation

1. Enable Compose policy enforcement and project ingress isolation. Leave any network group before enabling PROXY protocol. The Compose services must drop `NET_RAW` and keep `NET_RAW` and `NET_ADMIN` disabled. Redeploy to apply capability changes. An isolated network created before v1.6 can be recreated by switching to shared ingress and back during a maintenance window.
2. Add the forwarding rule in the project's Domains tab. PROXY modes publish on IPv4. The configured proxy address is the peer the backend must restrict to its PROXY listener. Keep the public listener on ordinary TCP. Stackport reports backend trust as unverified because a connection probe cannot establish the application's access policy.
3. For a project certificate, point the exact hostname at Stackport and allow public HTTP on port 80. Request the certificate in the same tab, select the service, mount directory, and reader group, then redeploy after the UI reports publication. The application can read the latest files through the mount's `current` directory. Resolve that directory once before opening both files to use one generation.
4. Recreate the affected service to detach a removed certificate. After a portable restore, review the certificate suggestions before starting the project. Confirm a suggestion by requesting its certificate, or dismiss it when the destination uses a different configuration.
5. During a peer move, review the imported project's certificate suggestions on the destination. The source stays stopped while the review is pending. The move resumes when the required certificates are published. Abort the move to return to the source.

Stackport will offer per-exposure PROXY protocol and deliver centrally issued certificates into selected project containers. Stackport owns public TCP listeners, hostname authorization, certificate issuance and renewal, and file distribution. Projects consume the PROXY header and choose when to reload their TLS configuration. The two features work independently.

## 1. TCP exposures with client addresses

### API and configuration

Keep the existing public port, Compose service, and container port fields. Add `proxyProtocol` to the existing create request and exposure response. Keep the public port unique across the instance and retain Stackport's reserved ports.

| `proxyProtocol` | Runtime | Backend receives |
| --- | --- | --- |
| `off` | Existing socat container | Original TCP payload |
| `v1` | HAProxy in TCP mode | PROXY v1 header followed by the original TCP payload |
| `v2` | HAProxy in TCP mode | PROXY v2 header followed by the original TCP payload |

Omitting the field defaults to `off` on creation. Reject unknown values and validate the target through the existing Compose service and declared-port checks. Add `PATCH /api/projects/:id/tcp-exposures/:exposureId` to change the mode and, where needed, the backend service and port in the same request. Keep the public port fixed for updates. This lets an operator stage a PROXY-aware backend before switching the public listener.

In the project TCP UI, show the selected mode, the bind and backend status, and the trusted proxy address where applicable. Explain that enabling the header requires a matching backend listener and that switching modes can interrupt connections. Keep the existing create/list/delete flows and default behavior. [HTTP routes](../../src/application/http/projects.ts) · [Target validation](../../src/modules/deployments/domainRoute.ts) · [Project TCP UI](../../client/src/pages/project/DomainsTab.tsx)

### Runtime and trust

- Keep one Stackport-owned container per exposure. Retain socat for `off`, and use a pinned HAProxy image for v1/v2. Render a small TCP configuration from validated fields, validate it before binding, and mount it read-only. Run with a read-only root filesystem, bounded resources, dropped capabilities, and no Docker socket. An unprivileged internal listener can serve a privileged public port through Docker's port mapping.
- Configure `send-proxy` or `send-proxy-v2` on the upstream connection. The public listener accepts ordinary TCP even when the backend expects a header. The backend receives the address HAProxy actually sees. Verify external IPv4 and IPv6 through the supported Linux Docker publishing path before claiming address preservation for either family. TLS, including in-band upgrades such as STARTTLS, remains byte passthrough. Use Docker DNS with runtime re-resolution of the project service alias so new connections follow a recreated backend. [HAProxy PROXY protocol](https://www.haproxy.com/documentation/haproxy-configuration-tutorials/proxying-essentials/client-ip-preservation/enable-proxy-protocol/) · [HAProxy DNS resolution](https://www.haproxy.com/documentation/haproxy-configuration-tutorials/proxying-essentials/dns-resolution/) · [Docker port publishing](https://docs.docker.com/engine/network/port-publishing/)
- Require Stackport ingress isolation and Compose policy enforcement for v1/v2. Reserve a stable private IPv4 address for the proxy on the project's isolated network, outside the dynamic allocation range. Extend network provisioning to track those reservations and reject collisions or capacity exhaustion. Preserve existing network layouts until a planned migration can recreate them safely. Present the address as the exact source the project's backend must authorize. A project network can contain multiple peers, so membership alone is insufficient. Verify the peer address seen by the backend and reject activation if the target is still attached to shared ingress, the proxy address differs from its reservation, or the target is outside the selected network. Block a switch back to shared ingress while PROXY exposures exist.
- Extend the isolation path to handle TCP-only projects. It currently builds its verification set from HTTP domains and can refuse an otherwise valid TCP-only project. Keep the HTTP and TCP checks appropriate to their protocols, and make isolation changes receive a per-project apply result. [Network isolation](../../src/modules/ingress/isolation.ts) · [TCP reconciliation](../../src/modules/ingress/tcp.ts)

### Apply and recovery

Add an additive migration for `proxy_protocol` with a database default of `off`. Persist proxy address reservations and any pending cutover with the exposure. Serialize mutations per exposure and network allocation per project. Use the existing unique public-port constraint across projects and treat the Docker bind result as authoritative for host conflicts. Use one lock order across deploy, isolation, and exposure changes. Release database transactions before calling Docker.

1. Validate the target, isolation and reservation, image availability, and candidate configuration before disturbing the current listener. Record the pending change and the last applied spec.
2. Replace the owned container and verify its image, network, published binding, and config digest. Report backend reachability separately. A stopped backend can leave a listener bound and waiting for traffic. A plain TCP connect alone establishes reachability only.
3. Commit the candidate as applied on success. On failure, recreate the previous runtime and retain its applied spec. If recovery also fails, report both errors and retry restoration on reconciliation. The application must keep the prior backend listener available during a coordinated rollback.
4. Reconcile on startup, relevant deployment and isolation events, and explicit retry. Use the pending record to resolve an interrupted cutover after inspecting Docker. Never replace an unrelated container or move an existing passthrough exposure during upgrade merely because the new modes are available.

Reuse the runtime ownership labels and error reporting in `tcp.ts`. Add an audit event for mode changes and connection diagnostics with bounded retention. Include bind and backend states in Stackport's ingress health view without treating a successful bind as an application readiness signal. Keep the current portable-backup policy that public TCP exposures are chosen on the destination instance. For an in-place Stackport update or restore point, verify that schema and runtime state reconcile together. [TCP runtime](../../src/modules/ingress/tcp.ts) · [Portable backup coverage](../../src/modules/backup/fullBackup.ts)

## 2. Managed certificate delivery

### Project and API contract

Add a **Certificates** section to the project ingress UI and a resource at `/api/projects/:id/certificates`. Support list and create on the collection, update consumers and remove on the binding, and retry on a binding action. Return the binding and its pending status on create so ACME runs outside the request. The create request identifies one canonical hostname and one or more Compose services. Each consumer specifies its read-only mount target and the numeric container group that may read the key. Use existing Stackport administrative authentication, scope all operations by project ID, and audit authorization and delivery changes. Project source files cannot grant certificate access.

Persist the project ID, hostname, internal Certbot lineage name, desired consumer mounts, and the issue and delivery status. Use a separate consumer table if needed for multiple services and mount targets. Store timestamps, expiry, serial or fingerprint, and bounded error codes or sanitized detail. Return metadata only. The UI shows independently whether a certificate has been issued, published, and mounted into the running service.

| Area | First release |
| --- | --- |
| Hostname | One exact hostname per binding, normalized with the existing ingress parser |
| Eligibility | Stackport administrator assigns the hostname to the project. The same project's existing route can also use that hostname |
| Challenge | Central Certbot and nginx webroot using HTTP-01 over public port 80 |
| Delivery | A Stackport-managed directory mounted read-only into the chosen services |
| Files | `current/fullchain.pem` and `current/privkey.pem`, resolved within the mount |
| Reload | Application responsibility |

### Hostname ownership and ACME

- Implement a common hostname claim check spanning project HTTP routes, project certificate bindings, the Stackport admin hostname, and generated redirect or certificate aliases. Back claims with a normalized unique key and hold a common lock or transaction through mutations, including admin hostname changes, rename, and import. Keep a claim while removal and mount cleanup are pending. Reject collisions with another project or the admin hostname. Existing claims stay authoritative during migration. Surface legacy ambiguities for resolution before enabling a conflicting export.
- Use a dedicated, Stackport-generated Certbot lineage per certificate binding. Keep the project-export key separate from any nginx or admin key even when the same project also serves the hostname over HTTPS. Use one SAN equal to the authorized hostname and check that exact name before publication. Reject unrecognized or stale lineage files. Keep existing system-domain Certbot issue, delete, and status behavior on their current route inventory.
- Add project issuance in `certificates/operations.ts` using the shared Certbot lock and webroot. Call it with an authorized binding and recheck that binding before any file is published. Use nginx's existing HTTP-01 fallback for mail-only hostnames and verify that customized nginx templates retain the challenge handler. Surface missing public DNS or an unreachable challenge as issuance failures with retry guidance. Keep staging material and account state outside production exports. [Certbot operations](../../src/modules/ingress/certificates/operations.ts) · [nginx challenge fallback](../../src/modules/ingress/nginx/configWriter.ts) · [Let's Encrypt challenge requirements](https://letsencrypt.org/docs/challenge-types/) · [Certbot documentation](https://eff-certbot.readthedocs.io/en/stable/using.html)

### Mounting and publishing

Create the export directory under a dedicated Stackport secret root, outside repositories and project data volume trees. Use server-owned paths derived from internal IDs and mount only the export for the selected consumer. The Stackport publisher resolves Certbot's lineage paths under the central store, verifies the certificate, validity, and matching key, and copies regular PEM files. The project mount exposes neither Certbot's account nor the system certificate tree.

- Keep directories owned by Stackport and writable only by the publisher. Set directory traversal and file readability for the explicitly configured group. Apply permissions before publication, and verify numeric IDs against the host/container mapping on the supported Docker runtime. A consumer with a different group gets its own export.
- Write the pair into a new generation directory on the same filesystem, then atomically switch the relative `current` symlink. Bind-mount the stable parent directory so the container sees replacements without recreation. Expose a generation path that a consumer can resolve once when opening both files. Two independent opens through `current` can straddle a rotation. Keep the previous generation briefly for in-progress readers and prune it after the retention window.
- Generate a separate Compose override after checking the repository's resolved Compose configuration. Validate that each selected service exists and that the normalized mount target is an absolute container path without conflicts with existing mounts or reserved container paths. Apply the override through the common Compose path for deploy, restart through Compose, service recreation, and rollback. Reject unsafe or conflicting targets on later deployments. Keep the ordinary Compose policy for project-authored binds and external volumes. Require policy enforcement for projects that receive these mounts. [Compose execution](../../src/modules/deployments/operations.ts) · [Compose mount policy](../../src/modules/deployments/compose/policy.ts)
- Wait for initial publication before applying a new TLS mount to a service. Leave an already running service in place if preparation fails. Once files exist, use Stackport's normal deploy or recreate action to apply the mount. Show the pending state until inspection confirms it on the running container. If a prior publication exists, a subsequent issue or publication failure leaves it available and raises status or expiry warnings.

### Renewal, cleanup, and restore

Run a per-binding delivery reconciliation after issue, after the renewal sweep, at startup, and on explicit retry. Read the authoritative lineage after Certbot releases its lock and compare its fingerprint with the last published generation. Handle partial renewal success per binding. Recheck the binding and consumer revisions under the project operation lock before publication, so deletion or reconfiguration cannot race a stale writer. Treat publication failures independently of ACME failures. Retries can use an already issued certificate and require no additional ACME call. Retry transient failures with backoff, and reuse Stackport's expiry notifications for an expiring export or one that falls behind the source lineage. [Renewal worker](../../src/modules/ingress/certificates/renewal.ts) · [Certificate notifications](../../src/modules/ingress/certificates/notify.ts)

On consumer removal, stop publication to that mount, remove it from the generated override, and use Stackport's service recreation flow to detach it from existing containers. Track cleanup until inspection confirms detachment. Project deletion stops or removes the project's containers before removing their exports. Delete export generations after detachment and retire the project lineage under the Certbot lock when the binding is removed. Hostname reassignment gets a fresh lineage and key. Surface partial cleanup and make it retryable. Normal removal does not revoke an exported certificate or invalidate a key already read by a consumer.

Keep private keys, export directories, and central ACME state out of portable project and instance backups. Carry binding metadata as a restore suggestion with the hostname, service, mount target, and group. Import with publication disabled until an administrator confirms destination ownership and DNS. Stage the binding before a restored service that requires it starts, and report that service as waiting if issuance is pending. Validate archives from older versions, update backup classification and project destroy paths, and document the distinction between portable restore and in-place update recovery. [Project archive](../../src/modules/backup/projectArchive.ts) · [Full restore](../../src/modules/backup/fullRestore.ts) · [Backup classification](../../src/modules/backup/classification.ts)

## Implementation sequence and release criteria

| Change set | Work | Verification |
| --- | --- | --- |
| 1. TCP contract and runtime | Add migration, API types, mode selection, HAProxy config and cutover recovery | Old rows and API callers use socat. Plain TCP and TLS retain their byte streams. v1/v2 fixtures receive the expected header. Invalid configs and bind conflicts preserve or restore the old runtime |
| 2. TCP trust and lifecycle | Add proxy address reservations, TCP-only isolation, status, and reconciliation | On real Linux, compare external client addresses to backend observations over supported IP families. Verify trusted-proxy enforcement, Docker restarts, backend IP change, failed cutover recovery, and unrelated listener continuity |
| 3. Certificate ownership and delivery | Add claims and consumer records, issued-only lineages, publisher, Compose override, and project UI | Reject conflicting claims, unauthorized service mounts, and invalid material. Issue a certificate for a hostname with only the ACME fallback. Verify with a fixture that the intended service can read the key and another project cannot mount the export |
| 4. Certificate lifecycle | Wire startup, renewal, retries, cleanup, backups and restore | Test partial renewals, interrupted publication, consistent pairs during rotation, last-good retention, detachment, key exclusion from archives, and pending restore from older and newer backups |

Extend the existing [TCP clean-install scenario](../../scripts/tests/clean-install.sh), [ingress fixture](../../scripts/e2e/app-ingress.cjs), and [certificate notification tests](../../tests/certificateNotifications.test.ts). Use test certificates or ACME staging in automated checks. Run a Linux gate with a fresh install and a `1.5.2` upgrade. Verify that an existing passthrough listener keeps working, an isolated PROXY-aware fixture can complete a TLS upgrade, and a certificate arrives in the container after rotation without a Stackport-triggered reload.

Before shipping, define the downgrade procedure. Disable PROXY modes through the new version before an older reconciler can replace those listeners with socat. Remove certificate bindings or plan a maintenance window for certificate-dependent services before downgrading to a version that cannot regenerate their Compose mounts. Verify rollback using Stackport's restore point alongside the runtime and database changes.

### Trusted PROXY boundary

PROXY protocol v1 and v2 carry connection metadata but do not authenticate it. A backend must only accept PROXY headers from its assigned Stackport proxy.

**Stackport responsibilities:**

- Generate PROXY headers from the actual incoming TCP connection. Never accept client-supplied PROXY headers on public listeners.
- Require project ingress isolation for PROXY-enabled exposures.
- Assign and persist a stable, exclusive private IP address for each proxy.
- Prevent other containers from claiming the reserved proxy address.
- Expose the trusted proxy address through the API and project UI.
- Prevent configuration changes that invalidate the established isolation or address reservation.

**Project responsibilities:**

- Enable the corresponding PROXY protocol on the target listener.
- Restrict access to that listener to the assigned Stackport proxy address, either through application-level validation or an enforced network boundary.
- Keep ordinary internal listeners separate when direct service-to-service communication is required.

Stackport must distinguish between a successfully configured PROXY exposure and a verified trusted backend. Project network isolation alone does not establish backend trust.

For applications that cannot restrict trusted PROXY sources, document the limitation. Network-level enforcement can be introduced separately if required.

**Acceptance tests:**

- External clients receive correct source-address attribution.
- Client-supplied PROXY headers cannot override Stackport-generated metadata.
- Another project cannot access the backend listener directly.
- An unauthorized container within the same project cannot successfully impersonate the trusted proxy.
- Proxy recreation preserves its reserved address.
- Existing non-PROXY exposures remain unaffected.
