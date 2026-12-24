import { Loader } from "lucide-react";
import { Navigate, useLocation, useParams } from "react-router-dom";
import { useSystemSelector } from "../../context/SystemContext";
import { projectPath, resolveProjectTab } from "../../lib/projectRoutes";

/** /instances/:id leads to the instance's place on its project's page. Notifications, toasts and older links know only the instance. */
export default function InstanceAddress() {
  const { id, tab } = useParams();
  const { hash } = useLocation();
  const instances = useSystemSelector((snap) => snap.instances);
  if (instances === null) return <main className="main main-wide"><div className="empty" style={{ padding: 48 }}><Loader size={22} className="spin" aria-label="Loading" /></div></main>;
  const instance = instances.find((item) => item.id === Number(id));
  return <Navigate replace to={instance ? projectPath(instance, resolveProjectTab(tab)?.tab, hash.slice(1) || undefined) : "/projects"} />;
}
