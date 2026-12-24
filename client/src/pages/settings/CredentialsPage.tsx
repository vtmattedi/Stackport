import Credentials from "./Credentials";
import HostingerPanel from "./HostingerPanel";

export default function CredentialsPage() {
  return (
    <>
      <Credentials />
      <section id="hostinger" aria-label="Hostinger"><HostingerPanel /></section>
    </>
  );
}
