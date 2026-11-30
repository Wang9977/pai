import { useState, type FormEvent } from "react";
import type { AuthStatus } from "../shared/contracts.js";
import { api } from "./api.js";

export function Login({ onLogin, notice }: { onLogin: (status: AuthStatus) => void; notice: string | null }) {
  const [username, setUsername] = useState("pai");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const status = await api<AuthStatus>("/auth/login", { method: "POST", body: { username, password } });
      setPassword("");
      onLogin(status);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "登录失败，请重试");
    } finally { setBusy(false); }
  }

  return <main className="login-page">
    <form className="card login-card" onSubmit={(event) => { void submit(event); }}>
      <span className="brand-mark">p.</span><div className="eyebrow">PERSONAL LEARNING AGENT</div>
      <h1>欢迎回到 PAI</h1><p>登录你的个人知识复习空间。</p>
      {notice && <p className="login-notice" role="status">{notice}</p>}
      {error && <div className="error-banner" role="alert">{error}</div>}
      <label htmlFor="login-username">用户名</label>
      <input id="login-username" name="username" value={username} onChange={(event) => setUsername(event.target.value)}
        autoComplete="username" required maxLength={80} disabled={busy} />
      <label htmlFor="login-password">密码</label>
      <input id="login-password" name="password" type="password" value={password} onChange={(event) => setPassword(event.target.value)}
        autoComplete="current-password" required maxLength={128} disabled={busy} />
      <button className="button primary" type="submit" disabled={busy}>{busy ? "正在登录…" : "登录"}</button>
      <small>登录状态保留 7 天。密码不保存在浏览器存储中。</small>
    </form>
  </main>;
}
