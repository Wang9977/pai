export function serverConfig(env: NodeJS.ProcessEnv) {
  const port = Number(env.PORT ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("PORT 必须是 1-65535 的整数");
  const host = env.HOST?.trim() || "127.0.0.1";
  if (host !== "127.0.0.1" && host !== "0.0.0.0") throw new Error("HOST 仅支持 127.0.0.1 或 0.0.0.0");
  const value = env.PAI_PUBLIC_ORIGIN?.trim();
  let origin: string | undefined;
  if (value) {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      throw new Error("PAI_PUBLIC_ORIGIN 必须是完整的 HTTP/HTTPS 来源地址");
    }
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password
      || url.pathname !== "/" || url.search || url.hash) {
      throw new Error("PAI_PUBLIC_ORIGIN 必须只包含 HTTP/HTTPS 协议、主机和可选端口，不能包含路径、凭据或查询参数");
    }
    origin = url.origin;
  }
  if (host === "0.0.0.0" && !origin) {
    throw new Error("对外监听需要配置 PAI_PUBLIC_ORIGIN；必须通过有登录保护的反向代理访问，不能直接暴露接口");
  }
  const publicHost = origin ? new URL(origin).hostname : null;
  if ((host === "0.0.0.0" || (publicHost && !["localhost", "127.0.0.1"].includes(publicHost)))
    && !env.PAI_LOGIN_PASSWORD_HASH?.trim()) {
    throw new Error("对外监听需要配置 PAI_LOGIN_PASSWORD_HASH，以启用站内登录保护");
  }
  return { port, host, origin };
}
