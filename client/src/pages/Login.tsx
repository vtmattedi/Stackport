import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { browserSupportsWebAuthn, startAuthentication } from "@simplewebauthn/browser";
import { Fingerprint, Loader } from "lucide-react";
import StackPortLoading from "@/components/StackPortLoading";
import { api, ApiError, clearSetupToken, isAuthenticated, markSignedIn, setSetupToken } from "../api/client";
import { SecretInput } from "../components/SecretInput";
import { Button } from "../components/ui/button";
import { Field } from "../components/ui/field";
import { Input } from "../components/ui/input";
import { afterLogin } from "../lib/afterLogin";
import { StackPortBrand } from "../logo/StackPortBrand";
import styles from "./Login.module.scss";

// "login" is the usual one. "setup" takes the one-time credential that stackport.sh or
// `stackport admin-recovery` printed; "create" and "recover" then set the real one
// (server: routes/setup.ts) and lead back to "login".
type Mode = "checking" | "login" | "setup" | "create" | "recover";
const TITLE: Record<Mode, string> = { checking: "Sign in", login: "Sign in", setup: "Set up this server", create: "Create your account", recover: "Choose a new sign in" };

export default function Login() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const destination = afterLogin(params.get("next"));
  const [mode, setMode] = useState<Mode>("checking");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState<"password" | "passkey" | null>(null);
  const [passkey, setPasskey] = useState(false);
  const [usePassword, setUsePassword] = useState(false);

  useEffect(() => {
    if (isAuthenticated()) { navigate(destination, { replace: true }); return; }
    api.getSetupStatus().then(({ initialized }) => setMode(initialized ? "login" : "setup")).catch(() => setMode("login"));
  }, [navigate, destination]);
  useEffect(() => {
    if (mode !== "login" || !browserSupportsWebAuthn()) return;
    let active = true;
    api.passkeyStatus().then(({ origin }) => { if (active) setPasskey(origin === window.location.origin); }).catch(() => {});
    return () => { active = false; };
  }, [mode]);

  function enter() {
    markSignedIn();
    navigate(destination, { replace: true });
  }
  async function run(kind: "password" | "passkey", failed: string, work: () => Promise<void>) {
    if (busy) return;
    setError("");
    setBusy(kind);
    try { await work(); }
    catch (failure) { setError(failure instanceof ApiError ? failure.message : failed); }
    finally { setBusy(null); }
  }
  const withPasskey = () => run("passkey", "The passkey was not used. Try again, or use your password.", async () => {
    const optionsJSON = await api.passkeyLoginOptions();
    await api.verifyPasskeyLogin(optionsJSON.challenge, await startAuthentication({ optionsJSON }));
    enter();
  });
  function next(to: Mode, message = "") {
    setUsername("");
    setPassword("");
    setRepeat("");
    setNotice(message);
    setMode(to);
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (mode === "login") return run("password", "Stackport does not answer. Check your connection.", async () => { await api.login(username, password); enter(); });
    if (mode === "setup") return run("password", "This is not the one-time credential.", async () => {
      const { token, kind } = await api.setupLogin(username, password);
      setSetupToken(token);
      next(kind === "recovery" ? "recover" : "create");
    });
    if (password.length < 8) { setError("The password needs at least 8 characters."); return; }
    if (password !== repeat) { setError("The two passwords are not the same."); return; }
    return run("password", "Nothing was saved. Try again.", async () => {
      if (mode === "recover") await api.setupRecovery(username, password); else await api.setupCreateAdmin(username, password);
      clearSetupToken();
      next("login", "Saved. Now sign in with it.");
    });
  }

  const choosing = mode === "create" || mode === "recover";
  const passkeyFirst = mode === "login" && passkey && !usePassword;
  const messages: ReactNode = <>{error && <p role="alert" className={styles.error}>{error}</p>}{notice && !error && <p role="status" className={styles.notice}>{notice}</p>}</>;
  return (
    <main className={styles.page}>
      <StackPortLoading show={mode === "checking"} />
      <div className={styles.box}>
        <StackPortBrand className={styles.brand} iconSize={44} showWordmark={false} />
        <h1>{TITLE[mode]}</h1>
        <p className={styles.host}>{window.location.host}</p>
        {passkeyFirst ? <div className={styles.form}>
          {messages}
          <Button type="button" size="lg" autoFocus disabled={!!busy} onClick={() => void withPasskey()}>{busy ? <Loader size={17} className="spin" /> : <Fingerprint size={17} />}Sign in with a passkey</Button>
          <Button type="button" size="lg" variant="ghost" disabled={!!busy} onClick={() => { setUsePassword(true); setError(""); }}>Use your password</Button>
        </div> : <form className={styles.form} onSubmit={(event) => void submit(event)}>
          {mode === "setup" && <p className={styles.help}>Use the name and one-time password that the installer or <code>stackport admin-recovery</code> printed.</p>}
          {messages}
          <Field label="Username" htmlFor="username"><Input key={mode} id="username" autoFocus autoComplete="username" autoCapitalize="none" spellCheck={false} value={username} required onChange={(event) => setUsername(event.target.value)} /></Field>
          <Field label={mode === "setup" ? "One-time password" : "Password"} htmlFor="password" hint={choosing ? "At least 8 characters." : undefined}><SecretInput id="password" autoComplete={mode === "login" ? "current-password" : choosing ? "new-password" : "off"} value={password} required onChange={setPassword} /></Field>
          {choosing && <Field label="Password again" htmlFor="repeat"><SecretInput id="repeat" autoComplete="new-password" value={repeat} required onChange={setRepeat} /></Field>}
          <Button type="submit" size="lg" disabled={!!busy}>{busy === "password" && <Loader size={17} className="spin" />}{mode === "login" ? "Sign in" : mode === "setup" ? "Continue" : "Save"}</Button>
          {mode === "login" && passkey && <Button type="button" size="lg" variant="ghost" disabled={!!busy} onClick={() => { setUsePassword(false); setError(""); }}>Use a passkey</Button>}
        </form>}
      </div>
    </main>
  );
}
