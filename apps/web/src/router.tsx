// A small router: four screens do not need a routing library.
import { useEffect, useSyncExternalStore } from 'react';

function subscribe(onChange: () => void): () => void {
  window.addEventListener('popstate', onChange);
  return () => window.removeEventListener('popstate', onChange);
}

const getHref = () => window.location.href;

// useSyncExternalStore re-reads the URL after subscribing, so a navigation made before then
// (a child's effect, say) is not lost.
export function usePathname(): { pathname: string; search: URLSearchParams } {
  const url = new URL(useSyncExternalStore(subscribe, getHref));
  return { pathname: url.pathname, search: url.searchParams };
}

export function navigate(path: string, { replace = false } = {}): void {
  if (replace) window.history.replaceState(null, '', path);
  else window.history.pushState(null, '', path);
  window.dispatchEvent(new PopStateEvent('popstate'));
}

/** Redirects from an effect, because navigating during render is not allowed. */
export function Redirect({ to }: { to: string }) {
  useEffect(() => {
    navigate(to, { replace: true });
  }, [to]);
  return null;
}
