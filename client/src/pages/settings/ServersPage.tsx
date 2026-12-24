import { useSearchParams } from "react-router-dom";
import ServerComparison from "../peers/ServerComparison";
import PeersSection from "./PeersSection";

/** Settings > Paired servers: what each server reports, then who may control whom. */
export default function ServersPage() {
  const pairing = useSearchParams()[0].has("pair");
  return <>{!pairing && <ServerComparison />}<PeersSection /></>;
}
