const KEY = "bb.selected-thread-route";

export function readSelectedThreadRoutePath(): string | null {
  try {
    return sessionStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function rememberSelectedThreadRoutePath(routePath: string): void {
  try {
    sessionStorage.setItem(KEY, routePath);
  } catch {}
}