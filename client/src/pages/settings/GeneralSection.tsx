import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { api } from "../../api/client";
import { Button } from "../../components/ui/button";

export default function GeneralSection() {
  const { data } = useQuery({ queryKey: ["stackport-version"], queryFn: api.getVersion });
  return (
    <section className="card" aria-label="Stackport version">
      <h2 className="card-title">Stackport {data && `v${data.version}`}</h2>
      <Button type="button" variant="outline" asChild><Link to="/host/maintenance">Manage updates</Link></Button>
    </section>
  );
}
