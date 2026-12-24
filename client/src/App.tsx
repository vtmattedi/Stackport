import { CommandPalette } from "./components/CommandPalette";
import { lazy, Suspense } from "react";
import { createBrowserRouter, RouterProvider, Routes, Route, Navigate, Outlet, useLocation, useParams } from "react-router-dom";
import { Loader } from "lucide-react";
import { isAuthenticated } from "./api/client";
import Nav from "./components/Nav";
import Login from "./pages/Login";
import { Toaster } from "./components/ui/sonner";
import { ConfirmProvider } from "./components/ConfirmDialog";
import { UnsavedChangesProvider } from "./components/UnsavedChanges";
import { GlobalRealtime } from "./components/GlobalRealtime";
import { GlobalActionToasts } from "./components/GlobalActionToasts";
import { BrowserPushRecoveryNotice } from "./components/BrowserPushRecoveryNotice";
import { UpdateNotice } from "./components/UpdateNotice";
import { SystemProvider } from "./context/SystemContext";

// Each page is its own chunk, so the login screen and first page don't download
// every other page (and their charting/terminal libraries) up front.
const Logs = lazy(() => import("./pages/Logs"));
const Home = lazy(() => import("./pages/Home"));
const Projects = lazy(() => import("./pages/Projects"));
const ProjectPage = lazy(() => import("./pages/ProjectPage"));
const ProjectDetails = lazy(() => import("./pages/ProjectDetails"));
const Credentials = lazy(() => import("./pages/Credentials"));
const System = lazy(() => import("./pages/System"));
const SettingsLayout = lazy(() => import("./pages/settings/SettingsLayout"));
const GeneralSection = lazy(() => import("./pages/settings/GeneralSection"));
const AccountSection = lazy(() => import("./pages/settings/AccountSection"));
const SourceControlSection = lazy(() => import("./pages/settings/SourceControlSection"));
const NotificationsSection = lazy(() => import("./pages/settings/NotificationsSection"));
const ProtectionsSection = lazy(() => import("./pages/settings/ProtectionsSection"));
const DomainsSection = lazy(() => import("./pages/settings/DomainsSection"));
const HostingerSection = lazy(() => import("./pages/settings/HostingerPanel"));
const InstanceAccessSection = lazy(() => import("./pages/system/StackportAddress").then((module) => ({ default: module.StackportAddress })));
const OAuthConsent = lazy(() => import("./pages/OAuthConsent"));
const McpSection = lazy(() => import("./pages/settings/McpSection"));
const PeersSection = lazy(() => import("./pages/settings/PeersSection"));
const BackupSection = lazy(() => import("./pages/settings/BackupSection"));
const FleetPage = lazy(() => import("./pages/peers/FleetPage"));
const PeerLayout = lazy(() => import("./pages/peers/PeerLayout"));
const PeerProjects = lazy(() => import("./pages/peers/PeerProjects"));
const NewPeerProject = lazy(() => import("./pages/peers/NewPeerProject"));
const PeerProject = lazy(() => import("./pages/peers/PeerProject"));
const LiveStatusSection = lazy(() => import("./pages/settings/LiveStatusSection"));
const InsightsLayout = lazy(() => import("./pages/insights/InsightsLayout"));
const InsightsOverview = lazy(() => import("./pages/insights/OverviewSection"));
const InsightsResources = lazy(() => import("./pages/insights/ResourcesSection"));
const InsightsTraffic = lazy(() => import("./pages/insights/TrafficSection"));
const InsightsRequests = lazy(() => import("./pages/insights/RequestsSection"));
const InsightsAnomalies = lazy(() => import("./pages/insights/AnomaliesSection"));

/** /system was renamed Host; keeps old links (section and ?tab=) working. */
function LegacySystemRedirect() {
  const { section } = useParams();
  const { search } = useLocation();
  return <Navigate to={`/host${section ? `/${section}` : ""}${search}`} replace />;
}

/** Shared shell for every signed-in page. Mounted once as a layout route, so
 *  navigating between pages keeps SystemProvider (and its live subscriptions and
 *  loaded data) alive instead of tearing it down and refetching everything. */
function PrivateLayout() {
  const location = useLocation();
  // The page that needed a sign-in (the OAuth consent page, above all) is remembered so Login can return to it.
  if (!isAuthenticated()) return <Navigate to={`/?next=${encodeURIComponent(location.pathname + location.search)}`} replace />;
  return (
    <SystemProvider>
      <div className="app-shell">
        <Nav />
        <GlobalRealtime />
        <GlobalActionToasts />
        <CommandPalette />
        <div className="app-content">
          <UpdateNotice />
          <BrowserPushRecoveryNotice />
          <Suspense
            fallback={(
              <main className="main">
                <div className="empty" style={{ padding: 48 }}><Loader size={22} className="spin" /></div>
              </main>
            )}
          >
            <Outlet />
          </Suspense>
        </div>
      </div>
    </SystemProvider>
  );
}

function AppRoutes() {
  return (
    <ConfirmProvider>
      <UnsavedChangesProvider>
        <Routes>
          <Route path="/" element={<Login />} />
          <Route element={<PrivateLayout />}>
            <Route path="/oauth/consent" element={<OAuthConsent />} />
            <Route path="/logs" element={<Logs />} />
            <Route path="/home" element={<Home />} />
            <Route path="/projects" element={<Projects />} />
            <Route path="/projects/:id/:tab?" element={<ProjectPage />} />
            <Route path="/instances/:id/:tab?" element={<ProjectDetails />} />
            <Route path="/fleet" element={<FleetPage />} />
            <Route path="/peers/:peerId" element={<PeerLayout />}>
              <Route index element={<PeerProjects />} />
              <Route path="new" element={<NewPeerProject />} />
              <Route path="projects/:projectId" element={<PeerProject />} />
            </Route>
            <Route path="/credentials" element={<Navigate to="/settings/credentials" replace />} />
            <Route path="/host/:section?" element={<System />} />
            <Route path="/system/:section?" element={<LegacySystemRedirect />} />
            <Route path="/infrastructure/*" element={<Navigate to="/host/hardware" replace />} />
            <Route path="/settings" element={<SettingsLayout />}>
              <Route index element={<Navigate to="general" replace />} />
              <Route path="general" element={<GeneralSection />} />
              <Route path="account" element={<AccountSection />} />
              <Route path="deploy-triggers" element={<Navigate to="/settings/github?view=triggers" replace />} />
              <Route path="infrastructure" element={<Navigate to="/settings/general" replace />} />
              <Route path="notifications" element={<NotificationsSection />} />
              <Route path="credentials" element={<Credentials />} />
              <Route path="mcp" element={<McpSection />} />
              <Route path="peers" element={<PeersSection />} />
              <Route path="backup" element={<BackupSection />} />
              <Route path="live-status" element={<LiveStatusSection />} />
              <Route path="protections" element={<ProtectionsSection />} />
              {/* Pages that moved: Container defaults and Project protections became Protections; Storage and Maintenance went to Host. */}
              <Route path="hardening" element={<Navigate to="/settings/protections" replace />} />
              <Route path="enforcement" element={<Navigate to="/settings/protections" replace />} />
              <Route path="storage" element={<Navigate to="/host/docker?view=storage" replace />} />
              <Route path="maintenance" element={<Navigate to="/host/docker?view=storage" replace />} />
              <Route path="domains" element={<DomainsSection />} />
              <Route path="hostinger" element={<HostingerSection />} />
              <Route path="access" element={<InstanceAccessSection />} />
              <Route path="github" element={<SourceControlSection />} />
              <Route path="encryption" element={<Navigate to="/settings/account?view=encryption" replace />} />
              <Route path="*" element={<Navigate to="general" replace />} />
            </Route>
            <Route path="/insights" element={<InsightsLayout />}>
              <Route index element={<Navigate to="overview" replace />} />
              <Route path="overview" element={<InsightsOverview />} />
              <Route path="resources" element={<InsightsResources />} />
              <Route path="traffic" element={<InsightsTraffic />} />
              <Route path="requests" element={<InsightsRequests />} />
              <Route path="anomalies" element={<InsightsAnomalies />} />
              <Route path="*" element={<Navigate to="overview" replace />} />
            </Route>
            <Route path="/metrics" element={<Navigate to="/insights/overview" replace />} />
            <Route path="/traffic" element={<Navigate to="/insights/traffic" replace />} />
          </Route>
          <Route path="/integrations" element={<Navigate to="/settings/general" replace />} />
          <Route path="/vps" element={<Navigate to="/host/hardware" replace />} />
          <Route path="/hardware" element={<Navigate to="/host/hardware" replace />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
        <Toaster position="top-right" />
      </UnsavedChangesProvider>
    </ConfirmProvider>
  );
}

// useBlocker, which guards unsaved forms, only works in a data router.
const router = createBrowserRouter([{ path: "*", element: <AppRoutes /> }]);

export default function App() {
  return <RouterProvider router={router} />;
}
