import { Server as SocketIOServer, Socket } from "socket.io";
import { getDatabase } from "../../config/database";
import { rowToProject, type ProjectRow } from "../../modules/projects/types";
import { getSystemSnapshot } from "../../modules/observability/snapshots/system";
import { getHardwareSnapshot } from "../../modules/observability/snapshots/hardware";
import { onProjectInventoryChanged, setRealtimeServer } from "../../application/realtime";
import { verifyStoredAuthToken } from "../../modules/identity/sessions";
import { isSameOrigin, readCookie, SESSION_COOKIE } from "../../modules/identity/sessionCookie";
import { actionRegistry, dockerPruneKey, nginxKey, projectRepoKey, projectSslKeyPrefix } from "../../modules/actions/registry";
import { attachDomains } from "../../modules/ingress/domains";
import { socketSessionIsLive, sweepEndedSessions } from "./sessionGuard";
import { bindDockerShellEvents } from "./shell";
import { bindDockerLogsEvents } from "./logs";
import { statusHub } from "../../modules/status/hub";
import { localStatusReport } from "../../modules/status/localReport";

type Channel = "system" | "projects" | "hardware";

const SESSION_SWEEP_MS = 30_000;

/** Action ids are UUIDs, or "legacy-<n>" for deploys copied from project_deploys. */
const ACTION_ID_RE = /^(?:[0-9a-f-]{36}|legacy-[0-9]+)$/;

const INTERVALS_MS: Record<Channel, number> = {
  system:   5_000,
  projects: 10_000,
  hardware: 15_000,
};

async function fetchChannel(channel: Channel): Promise<unknown> {
  switch (channel) {
    case "system":
      return getSystemSnapshot();
    case "projects": {
      const rows = getDatabase()
        .prepare("SELECT * FROM projects WHERE branch_parent_id IS NULL ORDER BY favorite DESC, name ASC")
        .all() as ProjectRow[];
      return attachDomains(rows.map(rowToProject));
    }
    case "hardware":
      return getHardwareSnapshot();
  }
}

function isChannel(s: string): s is Channel {
  return s in INTERVALS_MS;
}

export class SocketManager {
  private io: SocketIOServer;
  private timers = new Map<Channel, NodeJS.Timeout>();
  /** The last payload pushed to each channel's room, serialized. */
  private lastSent = new Map<Channel, string>();
  /** Closes sockets whose session has ended; see sessionGuard.ts. */
  private sessionSweep: NodeJS.Timeout;
  private homeSubscribers = new Set<Socket>();
  private stopHomeReports: (() => void) | null = null;
  private stopInventoryChanges: () => void;

  constructor(io: SocketIOServer) {
    this.io = io;
    setRealtimeServer(io);
    this.stopInventoryChanges = onProjectInventoryChanged(() => { void this.pushToRoom("projects"); });
    this.applyAuth();
    this.bindEvents();
    this.sessionSweep = setInterval(() => { sweepEndedSessions(this.io.sockets.sockets.values()); }, SESSION_SWEEP_MS);
    this.sessionSweep.unref();
  }

  // ── Auth middleware ────────────────────────────────────────────────────────

  private applyAuth(): void {
    this.io.use((socket: Socket, next) => {
      try {
        const explicit = (socket.handshake.auth as { token?: string }).token;
        const cookie = explicit ? null : readCookie(socket.handshake.headers.cookie, SESSION_COOKIE);
        // A cookie is ambient, so a browser's handshake must come from this host (S6).
        if (cookie && !isSameOrigin(socket.handshake.headers.origin, socket.handshake.headers.host)) throw new Error("Cross-origin");
        const token = explicit ?? cookie;
        if (!token) throw new Error("No token");
        const verified = verifyStoredAuthToken(token);
        if (!verified) throw new Error("Invalid token");
        socket.data["user"] = verified.username;
        socket.data["authTokenId"] = verified.tokenId;
        next();
      } catch {
        next(new Error("Unauthorized"));
      }
    });
  }

  // ── Connection events ──────────────────────────────────────────────────────

  private bindEvents(): void {
    this.io.on("connection", (socket: Socket) => {
      void socket.join("global");
      const sessionLive = (): boolean => socketSessionIsLive(socket);
      bindDockerShellEvents(socket, sessionLive);
      bindDockerLogsEvents(socket, sessionLive);
      socket.emit("system:actions:sync", {
        nginx: actionRegistry.get(nginxKey()) ?? null,
        certbot: actionRegistry.list("system:certbot:"),
        docker: actionRegistry.get(dockerPruneKey()) ?? null,
      });

      socket.on("subscribe", (ch: unknown) => {
        if (ch === "home") { this.subscribeHome(socket); return; }
        if (typeof ch !== "string" || !isChannel(ch)) return;
        void socket.join(ch);
        this.ensurePolling(ch, socket);
      });

      socket.on("unsubscribe", (ch: unknown) => {
        if (ch === "home") { this.unsubscribeHome(socket); return; }
        if (typeof ch !== "string" || !isChannel(ch)) return;
        void socket.leave(ch);
        this.stopIfEmpty(ch);
      });

      // Generic action output: replay from `fromSeq` (or the whole log), then live
      // chunks in the action's room. Clients drop chunks with a seq they already have,
      // so the overlap between replay and live output is harmless.
      socket.on("action:attach", (payload: unknown) => {
        const { id, fromSeq } = (payload ?? {}) as { id?: unknown; fromSeq?: unknown };
        if (typeof id !== "string" || !ACTION_ID_RE.test(id)) return;
        const from = typeof fromSeq === "number" && Number.isInteger(fromSeq) && fromSeq >= 0 ? fromSeq : 0;
        void socket.join(`action:${id}`);
        const replay = actionRegistry.replay(id, from);
        socket.emit("action:output", replay ?? { id, chunks: [], reset: "", nextSeq: 0, done: true });
      });

      socket.on("action:detach", (id: unknown) => {
        if (typeof id !== "string" || !ACTION_ID_RE.test(id)) return;
        void socket.leave(`action:${id}`);
      });

      socket.on("deploy:subscribe", (projectId: unknown) => {
        if (typeof projectId !== "number" || !Number.isInteger(projectId) || projectId <= 0) return;
        void socket.join(`deploy:${projectId}`);
        socket.emit("project:deploy:sync", {
          repo: actionRegistry.get(projectRepoKey(projectId)) ?? null,
          ssl: actionRegistry.list(projectSslKeyPrefix(projectId)),
        });
      });

      socket.on("deploy:unsubscribe", (projectId: unknown) => {
        if (typeof projectId !== "number" || !Number.isInteger(projectId) || projectId <= 0) return;
        void socket.leave(`deploy:${projectId}`);
      });

      socket.on("project:subscribe", (projectId: unknown) => {
        if (typeof projectId !== "number" || !Number.isInteger(projectId) || projectId <= 0) return;
        void socket.join(`project:${projectId}`);
        void this.pushProject(socket, projectId);
      });

      socket.on("project:unsubscribe", (projectId: unknown) => {
        if (typeof projectId !== "number" || !Number.isInteger(projectId) || projectId <= 0) return;
        void socket.leave(`project:${projectId}`);
      });

      // Immediate push for a single socket (manual refresh)
      socket.on("refresh", (ch: unknown) => {
        if (typeof ch !== "string" || !isChannel(ch)) return;
        fetchChannel(ch)
          .then((data) => socket.emit(`data:${ch}`, data))
          .catch(() => { /* ignore */ });
      });

      socket.on("latency:ping", (ack: unknown) => {
        if (typeof ack === "function") ack();
      });

      socket.on("disconnect", () => {
        this.unsubscribeHome(socket);
        for (const ch of Object.keys(INTERVALS_MS) as Channel[]) {
          this.stopIfEmpty(ch);
        }
      });
    });
  }

  private subscribeHome(socket: Socket): void {
    if (!socketSessionIsLive(socket) || this.homeSubscribers.has(socket)) return;
    this.homeSubscribers.add(socket);
    this.stopHomeReports ??= statusHub.subscribeReport(() => {
      const report = localStatusReport();
      for (const client of this.homeSubscribers) {
        if (socketSessionIsLive(client)) client.emit("data:home", report);
        else client.disconnect(true);
      }
    });
    const initial = localStatusReport();
    if (initial) socket.emit("data:home", initial);
    if (!initial || initial.stale) void statusHub.refresh();
  }

  private unsubscribeHome(socket: Socket): void {
    this.homeSubscribers.delete(socket);
    if (this.homeSubscribers.size !== 0) return;
    this.stopHomeReports?.();
    this.stopHomeReports = null;
  }

  // ── Polling lifecycle ─────────────────────────────────────────────────────

  private ensurePolling(channel: Channel, subscriber: Socket): void {
    if (this.timers.has(channel)) {
      // Already polling: the new subscriber gets its own copy now. Ticks only push
      // changes, so it might otherwise wait indefinitely.
      fetchChannel(channel)
        .then((data) => subscriber.emit(`data:${channel}`, data))
        .catch(() => { /* the next change reaches it */ });
      return;
    }
    void this.pushToRoom(channel);
    // eslint-disable-next-line security/detect-object-injection -- the key is a channel name from a fixed union type.
    const timer = setInterval(() => void this.pushToRoom(channel), INTERVALS_MS[channel]);
    this.timers.set(channel, timer);
  }

  private async pushToRoom(channel: Channel): Promise<void> {
    const size = this.io.sockets.adapter.rooms.get(channel)?.size ?? 0;
    if (size === 0) { this.stopPolling(channel); return; }
    try {
      const data = await fetchChannel(channel);
      // Unchanged data isn't sent again: it would cost every client bandwidth (a big
      // system snapshot every 5 s) and queue ahead of anything else on the socket.
      const serialized = JSON.stringify(data);
      if (serialized === this.lastSent.get(channel)) return;
      this.lastSent.set(channel, serialized);
      this.io.to(channel).emit(`data:${channel}`, data);
    } catch { /* silent — client keeps last data */ }
  }

  private pushProject(socket: Socket, projectId: number): void {
    const row = getDatabase().prepare("SELECT * FROM projects WHERE id = ?").get(projectId) as ProjectRow | undefined;
    if (!row) return;
    socket.emit("project:update", {
      projectId,
      project: rowToProject(row),
      ports: [],
      ok: true,
      output: "",
    });
  }

  private stopIfEmpty(channel: Channel): void {
    const size = this.io.sockets.adapter.rooms.get(channel)?.size ?? 0;
    if (size === 0) this.stopPolling(channel);
  }

  private stopPolling(channel: Channel): void {
    const t = this.timers.get(channel);
    if (t) { clearInterval(t); this.timers.delete(channel); }
    this.lastSent.delete(channel);
  }

  // ── Shutdown ──────────────────────────────────────────────────────────────

  stop(): void {
    this.stopInventoryChanges();
    this.homeSubscribers.clear();
    this.stopHomeReports?.();
    this.stopHomeReports = null;
    clearInterval(this.sessionSweep);
    for (const t of this.timers.values()) clearInterval(t);
    this.timers.clear();
  }
}
