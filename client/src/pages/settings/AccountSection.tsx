import { useState } from "react";
import { KeyRound } from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";
import { Button } from "../../components/ui/button";
import { Stack } from "../../components/ui/stack";
import { ChangePasswordDialog } from "./ChangePasswordDialog";
import EncryptionSection from "./encryption/EncryptionSection";
import styles from "../Settings.module.scss";

export default function AccountSection() {
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [params] = useSearchParams();
  const encryption = params.get("view") === "encryption";
  return <Stack gap={4}>
    <nav aria-label="Account views" className="form-actions">
      <Button asChild size="sm" variant={encryption ? "outline" : "secondary"}>
        <Link to="/settings/account" aria-current={encryption ? undefined : "page"}>Password</Link>
      </Button>
      <Button asChild size="sm" variant={encryption ? "secondary" : "outline"}>
        <Link to="/settings/account?view=encryption" aria-current={encryption ? "page" : undefined}>Key rotation</Link>
      </Button>
    </nav>
    {encryption ? <EncryptionSection /> : <section className="card">
    <div className={styles.passwordRow}>
      <div>
        <div className="card-title"><KeyRound size={12} />Admin password</div>
        <span className="muted-text">The password used to sign in to this Stackport.</span>
      </div>
      <Button type="button" variant="outline" size="sm" onClick={() => setPasswordOpen(true)}>Change password</Button>
    </div>
    {passwordOpen && <ChangePasswordDialog onClose={() => setPasswordOpen(false)} />}
    </section>}
  </Stack>;
}
