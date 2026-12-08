import { Link, useSearchParams } from "react-router-dom";
import { Button } from "../../components/ui/button";
import { Stack } from "../../components/ui/stack";
import EnforcementSection from "./EnforcementSection";
import HardeningSection from "./HardeningSection";

/** The container defaults every protected project gets, and which projects still lack a protection. */
export default function ProtectionsSection() {
  const [params] = useSearchParams();
  const compliance = params.get("view") === "projects";
  return (
    <Stack gap={4}>
      <nav aria-label="Protection views" className="form-actions">
        <Button asChild size="sm" variant={compliance ? "outline" : "secondary"}>
          <Link to="/settings/protections" aria-current={compliance ? undefined : "page"}>Instance defaults</Link>
        </Button>
        <Button asChild size="sm" variant={compliance ? "secondary" : "outline"}>
          <Link to="/settings/protections?view=projects" aria-current={compliance ? "page" : undefined}>Project compliance</Link>
        </Button>
      </nav>
      {compliance ? <EnforcementSection /> : <HardeningSection />}
    </Stack>
  );
}
