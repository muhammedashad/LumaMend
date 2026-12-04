import { StrictMode } from 'react';
import { renderToString } from 'react-dom/server';
import App from './App';
import { PUBLIC_DOC_ROUTE_IDS, ROUTE_LIST, type RouteSeoMeta } from './seo/routes';

export interface PrerenderedRouteOutput extends RouteSeoMeta {
  appHtml: string;
}

export function renderAllRoutes(): PrerenderedRouteOutput[] {
  const publicSet = new Set<string>(['home', ...PUBLIC_DOC_ROUTE_IDS]);
  return ROUTE_LIST.map((route) => ({
    ...route,
    appHtml: publicSet.has(route.id)
      ? renderToString(
          <StrictMode>
            <App initialRoute={route.id} isSsr />
          </StrictMode>
        )
      : '',
  }));
}
