import { useEffect } from "react";
import { useRouteError } from "react-router-dom";
import { Button } from "../components/ui/button";
import { StackPortBrand } from "../logo/StackPortBrand";
import styles from "./Login.module.scss";

/** Shown in place of the app when a page breaks while it is drawn. */
export default function ErrorPage() {
  const error = useRouteError();
  useEffect(() => { console.error(error); }, [error]);
  return (
    <main className={styles.page}>
      <div className={styles.box} role="alert">
        <StackPortBrand className={styles.brand} iconSize={44} showWordmark={false} />
        <h1>This page broke</h1>
        <p className={styles.host}>Your projects are not affected. They run without this page.</p>
        <div className={styles.form}>
          <Button type="button" size="lg" onClick={() => window.location.reload()}>Load it again</Button>
          <Button asChild size="lg" variant="outline"><a href="/overview">Go to the overview</a></Button>
          <details className={styles.help}><summary>What went wrong</summary><pre className="output-block mt-2">{error instanceof Error ? error.message : String(error)}</pre></details>
        </div>
      </div>
    </main>
  );
}
