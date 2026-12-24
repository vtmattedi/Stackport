import SubShell from "../../components/SubShell";
import { SERVER_SECTIONS } from "../../lib/navigation";

export default function ServerLayout() {
  return <SubShell title="Server" basePath="/server" sections={SERVER_SECTIONS} />;
}
