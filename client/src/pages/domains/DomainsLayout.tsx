import SubShell from "../../components/SubShell";
import { DOMAIN_SECTIONS } from "../../lib/navigation";

export default function DomainsLayout() {
  return <SubShell title="Domains" basePath="/domains" sections={DOMAIN_SECTIONS} />;
}
