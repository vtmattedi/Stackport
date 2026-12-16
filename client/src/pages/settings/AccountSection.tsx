import { useState } from "react";
import { KeyRound } from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";
import { Button } from "../../components/ui/button";
import { Stack } from "../../components/ui/stack";
import { ChangePasswordDialog } from "./ChangePasswordDialog";
import EncryptionSection from "./encryption/EncryptionSection";
import PasskeysSection from "./PasskeysSection";
import styles from "../Settings.module.scss";

const VIEWS = [
  { value: "password", label: "Password", path: "/settings/account" },
  { value: "passkeys", label: "Passkeys", path: "/settings/account?view=passkeys" },
  { value: "encryption", label: "Key rotation", path: "/settings/account?view=encryption" },
] as const;

export default function AccountSection() {
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [params] = useSearchParams();
  const view = VIEWS.find(({ value }) => value === params.get("view"))?.value ?? "password";
  return <Stack gap={4}>
    <nav aria-label="Account views" className="form-actions">
      {VIEWS.map(({ value, label, path }) => (
        <Button key={value} asChild size="sm" variant={view === value ? "secondary" : "outline"}>
          <Link to={path} aria-current={view === value ? "page" : undefined}>{label}</Link>
        </Button>
      ))}
    </nav>
    {view === "encryption" && <EncryptionSection />}
    {view === "passkeys" && <PasskeysSection />}
    {view === "password" && <section className="card">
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
