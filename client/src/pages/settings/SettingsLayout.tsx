import { Outlet, useLocation } from "react-router-dom";
import { Settings as SettingsIcon } from "lucide-react";
import SubShell, { SubShellSectionHeader } from "../../components/SubShell";
import { SETTINGS_SECTIONS } from "../../lib/settingsSections";

export default function SettingsLayout() {
  const { pathname } = useLocation();
  const active = SETTINGS_SECTIONS.find(({ path }) => pathname.startsWith(`/settings/${path}`));
  return (
    <SubShell title="Settings" icon={SettingsIcon} basePath="/settings" sections={SETTINGS_SECTIONS}>
      {active && <SubShellSectionHeader title={active.label} icon={active.icon} description={active.description} />}
      <Outlet />
    </SubShell>
  );
}
