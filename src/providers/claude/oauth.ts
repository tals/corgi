export function authorizationUrl(url: URL): boolean {
  if (url.username || url.password) return false;
  return (
    (url.origin === "https://claude.ai" && url.pathname === "/oauth/authorize") ||
    (url.origin === "https://claude.com" && url.pathname === "/cai/oauth/authorize")
  );
}
