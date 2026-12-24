import { useState } from "react";
import { Button } from "../../components/ui/button";
import { ChangePasswordPanel } from "./ChangePasswordPanel";
import EncryptionSection from "./encryption/EncryptionSection";
import PasskeysSection from "./PasskeysSection";
import { Group } from "./parts";
import parts from "./parts.module.scss";

export default function AccountSection() {
  const [changing, setChanging] = useState(false);
  return (
    <div className={parts.page}>
      <Group id="sign-in" title="Password">
        <ul className={parts.list}><li className={parts.row}><span>Administrator password</span><span>Always works, with or without passkeys</span><span className={parts.tools}><Button type="button" variant="outline" onClick={() => setChanging(true)}>Change</Button></span></li></ul>
      </Group>
      <PasskeysSection />
      <EncryptionSection />
      {changing && <ChangePasswordPanel onClose={() => setChanging(false)} />}
    </div>
  );
}
