import { useNavigate } from "react-router-dom";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Hint } from "../../components/ui/text";
import { useHostingerSettings } from "../../hooks/useHostingerSettings";
import { DnsManagement } from "./DnsManagement";

export default function DnsPage() {
  const navigate = useNavigate();
  const { data, error } = useHostingerSettings();
  if (error) return <Alert variant="destructive"><AlertDescription>{error.message}</AlertDescription></Alert>;
  if (!data) return <Hint>Loading DNS settings…</Hint>;
  return <DnsManagement providerEnabled={data.enabled && data.hasToken} showDomains={() => navigate("/domains/base")} />;
}
