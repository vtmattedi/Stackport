import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { api } from "../../api/client";
import { ActivityLine } from "../../components/ActivityLine";
import { useRunningActionRecords } from "../../context/ActionTracker";
import styles from "./Overview.module.scss";

export function RecentActivity() {
  // A run that starts or ends changes the list, so it is read again then and not only on the timer.
  const running = useRunningActionRecords().map(({ id }) => id).join();
  const { data, error } = useQuery({
    queryKey: ["activity", "recent", running], queryFn: () => api.getActivity({ limit: 7 }), refetchInterval: 30_000, placeholderData: keepPreviousData,
  });
  return (
    <section className={styles.card} aria-labelledby="recent-heading">
      <header><h2 id="recent-heading">Recent activity</h2><Link to="/activity">All activity</Link></header>
      {error && !data ? <p className={styles.calm} role="alert">The activity could not be loaded.</p>
        : data?.items.length === 0 ? <p className={styles.calm}>Nothing yet.</p>
        : <ul className={styles.feed}>{data?.items.map((item) => <li key={item.id}><ActivityLine item={item} /></li>)}</ul>}
    </section>
  );
}
