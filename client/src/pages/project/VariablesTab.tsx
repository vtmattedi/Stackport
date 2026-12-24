import { Loader } from "lucide-react";
import { Link } from "react-router-dom";
import { EnvEditor } from "../../components/EnvEditor";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Prose } from "../../components/ui/text";
import { projectPath } from "../../lib/projectRoutes";
import { useProjectPage } from "./ProjectContext";
import { useProjectEnvFiles } from "./useProjectData";
import styles from "./ProjectPage.module.scss";

export default function VariablesTab() {
  const { instance, siblings } = useProjectPage();
  const inherited = instance.envMode === "shared_primary";
  const primary = siblings.find((item) => item.isPrimary);
  const [files, setFiles, loading, error] = useProjectEnvFiles(instance.id, !inherited);
  if (inherited) {
    return (
      <section className={styles.first}>
        <div><h2>It uses the variables of {primary?.instanceName ?? "the main instance"}</h2>
          <Prose>They are read each time this instance deploys. Change them there; the change arrives here with the next deploy.</Prose></div>
        {primary && <Button asChild variant="outline"><Link to={projectPath(primary, "variables")}>Open them</Link></Button>}
      </section>
    );
  }
  if (loading) return <div className="empty" style={{ padding: 48 }}><Loader size={22} className="spin" aria-label="Loading" /></div>;
  if (error) return <Alert variant="destructive"><AlertDescription>{error.message}</AlertDescription></Alert>;
  return <div className={styles.readable}><EnvEditor projectId={instance.id} files={files} onFilesChange={setFiles} /></div>;
}
