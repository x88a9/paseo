export const TRIO_ROUTE = "/trio" as const;

export function buildTrioRoute() {
  return TRIO_ROUTE;
}

export function buildTrioRunRoute(serverId: string, runId: string) {
  return `${TRIO_ROUTE}/${encodeURIComponent(serverId)}/${encodeURIComponent(runId)}` as const;
}

/** The app chrome (sidebar) stays visible on every Trio route. */
export function isTrioPathname(pathname: string): boolean {
  return pathname === TRIO_ROUTE || pathname.startsWith(`${TRIO_ROUTE}/`);
}
