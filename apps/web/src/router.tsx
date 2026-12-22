// A small router: four screens do not need a routing library.
import { useCallback, useEffect, useState } from 'react';

export function usePathname(): { pathname: string; search: URLSearchParams } {
  const [location, setLocation] = useState(() => window.location.href);
  useEffect(() => {
    const onChange = () => setLocation(window.location.href);
    window.addEventListener('popstate', onChange);
    return () => window.removeEventListener('popstate', onChange);
  }, []);
  const url = new URL(location);
  return { pathname: url.pathname, search: url.searchParams };
}

export function navigate(path: string, { replace = false } = {}): void {
  if (replace) window.history.replaceState(null, '', path);
  else window.history.pushState(null, '', path);
  window.dispatchEvent(new PopStateEvent('popstate'));
}

/** A link that navigates in-app, so the page does not reload. */
export function useNavigate(): (path: string, options?: { replace?: boolean }) => void {
  return useCallback((path, options) => navigate(path, options), []);
}
