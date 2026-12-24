import { lazy, Suspense } from "react";
import { createBrowserRouter, RouterProvider, Routes, Route, Navigate, Outlet, useLocation } from "react-router-dom";
import { Loader } from "lucide-react";
import { isAuthenticated } from "./api/client";
import { Shell } from "./components/shell/Shell";
import { usePhone } from "./hooks/useMediaQuery";
import { legacyTarget } from "./lib/legacyRoutes";
import Login from "./pages/Login";
import ErrorPage from "./pages/ErrorPage";
import { Toaster } from "./components/ui/sonner";
import { CommandPalette } from "./components/CommandPalette";
import { ConfirmProvider } from "./components/ConfirmDialog";
import { DeployPanelProvider } from "./components/deploy/DeployPanel";
import { UnsavedChangesProvider } from "./components/UnsavedChanges";
import { GlobalRealtime } from "./components/GlobalRealtime";
import { GlobalActionToasts } from "./components/GlobalActionToasts";
import { BrowserPushRecoveryNotice } from "./components/BrowserPushRecoveryNotice";
import { UpdateNotice } from "./components/UpdateNotice";
import { SystemProvider } from "./context/SystemContext";

// Each page is its own chunk, so the login screen and first page don't download
// every other page (and their charting/terminal libraries) up front.
const ActivityLayout = lazy(() => import("./pages/activity/ActivityLayout"));
const Timeline = lazy(() => import("./pages/activity/Timeline").then((module) => ({ default: module.Timeline })));
const GithubDeliveries = lazy(() => import("./pages/activity/GithubDeliveries").then((module) => ({ default: module.GithubDeliveries })));
const NotificationHistory = lazy(() => import("./pages/activity/NotificationHistory").then((module) => ({ default: module.NotificationHistory })));
const Overview = lazy(() => import("./pages/overview/Overview"));
const Projects = lazy(() => import("./pages/Projects"));
const ProjectPage = lazy(() => import("./pages/project/ProjectPage"));
const InstanceAddress = lazy(() => import("./pages/project/InstanceAddress"));
const OAuthConsent = lazy(() => import("./pages/OAuthConsent"));

const DomainsLayout = lazy(() => import("./pages/domains/DomainsLayout"));
const HostnamesPage = lazy(() => import("./pages/domains/HostnamesPage"));
const BaseDomains = lazy(() => import("./pages/domains/BaseDomains").then((module) => ({ default: module.BaseDomains })));
const StackportAddress = lazy(() => import("./pages/domains/StackportAddress").then((module) => ({ default: module.StackportAddress })));
const ProxySection = lazy(() => import("./pages/domains/ProxySection").then((module) => ({ default: module.ProxySection })));

const TrafficLayout = lazy(() => import("./pages/traffic/TrafficLayout"));
const TrafficOverview = lazy(() => import("./pages/traffic/TrafficOverview"));
const TrafficRequests = lazy(() => import("./pages/traffic/RequestsPage"));
const TrafficAnomalies = lazy(() => import("./pages/traffic/AnomaliesPage"));

const ServerLayout = lazy(() => import("./pages/server/ServerLayout"));
const HealthPage = lazy(() => import("./pages/server/HealthPage"));
const ContainersPage = lazy(() => import("./pages/server/ContainersPage"));
const StorageSection = lazy(() => import("./pages/server/StorageSection"));
const NetworksSection = lazy(() => import("./pages/server/NetworksSection").then((module) => ({ default: module.NetworksSection })));
const BackupsPage = lazy(() => import("./pages/server/backup/BackupsPage"));
const UpdatesPage = lazy(() => import("./pages/server/UpdatesPage"));

const SettingsLayout = lazy(() => import("./pages/settings/SettingsLayout"));
const NotificationsSection = lazy(() => import("./pages/settings/NotificationsSection"));
const AccountSection = lazy(() => import("./pages/settings/AccountSection"));
const GitPage = lazy(() => import("./pages/settings/GitPage"));
const DefaultsPage = lazy(() => import("./pages/settings/DefaultsPage"));
const CredentialsPage = lazy(() => import("./pages/settings/CredentialsPage"));
const ApiPage = lazy(() => import("./pages/settings/ApiPage"));
const ServersPage = lazy(() => import("./pages/settings/ServersPage"));

const PeerLayout = lazy(() => import("./pages/peers/PeerLayout"));
const PeerProjects = lazy(() => import("./pages/peers/PeerProjects"));
const NewPeerProject = lazy(() => import("./pages/peers/NewPeerProject"));
const PeerProject = lazy(() => import("./pages/peers/PeerProject"));

/** Pages that moved keep answering at their old address; anything unknown goes to the overview. */
function MovedPage() {
  const { pathname, search, hash } = useLocation();
  return <Navigate to={legacyTarget(pathname, search, hash) ?? "/overview"} replace />;
}

/** Settings had more sections; an unknown one shows the list instead of leaving Settings. */
function MovedSetting() {
  const { pathname, search, hash } = useLocation();
  return <Navigate to={legacyTarget(pathname, search, hash) ?? "/settings"} replace />;
}

/** Shared shell for every signed-in page. Mounted once as a layout route, so
 *  navigating between pages keeps SystemProvider (and its live subscriptions and
 *  loaded data) alive instead of tearing it down and refetching everything. */
function PrivateLayout() {
  const location = useLocation();
  // The page that needed a sign-in (the OAuth consent page, above all) is remembered so Login can return to it.
  if (!isAuthenticated()) return <Navigate to={`/?next=${encodeURIComponent(location.pathname + location.search + location.hash)}`} replace />;
  return (
    <SystemProvider>
      <GlobalRealtime />
      <GlobalActionToasts />
      <DeployPanelProvider>
        <CommandPalette />
        <Shell>
          <UpdateNotice />
          <BrowserPushRecoveryNotice />
          <Suspense fallback={<main className="main"><div className="empty" style={{ padding: 48 }}><Loader size={22} className="spin" /></div></main>}>
            <Outlet />
          </Suspense>
        </Shell>
      </DeployPanelProvider>
    </SystemProvider>
  );
}

function AppRoutes() {
  const phone = usePhone();
  return (
    <ConfirmProvider>
      <UnsavedChangesProvider>
        <Routes>
          <Route path="/" element={<Login />} />
          <Route element={<PrivateLayout />}>
            <Route path="/oauth/consent" element={<OAuthConsent />} />
            <Route path="/overview" element={<Overview />} />
            <Route path="/projects" element={<Projects />} />
            <Route path="/projects/:id/:tab?" element={<ProjectPage />} />
            <Route path="/instances/:id/:tab?" element={<InstanceAddress />} />
            <Route path="/peers/:peerId" element={<PeerLayout />}>
              <Route index element={<PeerProjects />} />
              <Route path="new" element={<NewPeerProject />} />
              <Route path="projects/:projectId" element={<PeerProject />} />
            </Route>
            <Route path="/domains" element={<DomainsLayout />}>
              <Route path="hostnames" element={<HostnamesPage />} />
              <Route path="base" element={<BaseDomains />} />
              <Route path="dns" element={<Navigate to="/domains/base" replace />} />
              <Route path="console" element={<StackportAddress />} />
              <Route path="proxy" element={<ProxySection />} />
              <Route path="*" element={<Navigate to="/domains/hostnames" replace />} />
              <Route index element={<Navigate to="/domains/hostnames" replace />} />
            </Route>
            <Route path="/traffic" element={<TrafficLayout />}>
              <Route path="overview" element={<TrafficOverview />} />
              <Route path="hostnames" element={<Navigate to="/traffic/overview" replace />} />
              <Route path="requests" element={<TrafficRequests />} />
              <Route path="anomalies" element={<TrafficAnomalies />} />
              <Route path="*" element={<Navigate to="/traffic/overview" replace />} />
              <Route index element={<Navigate to="/traffic/overview" replace />} />
            </Route>
            <Route path="/activity" element={<ActivityLayout />}>
              <Route index element={<Timeline />} />
              <Route path="timeline" element={<Navigate to="/activity" replace />} />
              <Route path="github" element={<GithubDeliveries />} />
              <Route path="notifications" element={<NotificationHistory />} />
              <Route path="*" element={<Navigate to="/activity" replace />} />
            </Route>
            <Route path="/server" element={<ServerLayout />}>
              <Route path="health" element={<HealthPage />} />
              <Route path="containers" element={<ContainersPage />} />
              <Route path="network" element={<NetworksSection />} />
              <Route path="storage" element={<StorageSection />} />
              <Route path="backups" element={<BackupsPage />} />
              <Route path="updates" element={<UpdatesPage />} />
              <Route path="*" element={<Navigate to="/server/health" replace />} />
              <Route index element={<Navigate to="/server/health" replace />} />
            </Route>
            <Route path="/settings" element={<SettingsLayout />}>
              <Route path="notifications" element={<NotificationsSection />} />
              <Route path="account" element={<AccountSection />} />
              <Route path="git" element={<GitPage />} />
              <Route path="defaults" element={<DefaultsPage />} />
              <Route path="credentials" element={<CredentialsPage />} />
              <Route path="api" element={<ApiPage />} />
              <Route path="servers" element={<ServersPage />} />
              <Route path="*" element={<MovedSetting />} />
            </Route>
            <Route path="*" element={<MovedPage />} />
          </Route>
        </Routes>
        {/* Beside the sidebar on a desktop: the corner on the right belongs to panels and their buttons. */}
        <Toaster position={phone ? "top-center" : "bottom-left"} offset={phone ? { top: "calc(64px + env(safe-area-inset-top))" } : { bottom: 20, left: 260 }} mobileOffset={{ top: "calc(64px + env(safe-area-inset-top))" }} />
      </UnsavedChangesProvider>
    </ConfirmProvider>
  );
}

// useBlocker, which guards unsaved forms, only works in a data router.
const router = createBrowserRouter([{ path: "*", element: <AppRoutes />, errorElement: <ErrorPage /> }]);

export default function App() {
  return <RouterProvider router={router} />;
}
