import { StrictMode } from 'react';
import { renderToString } from 'react-dom/server';
import App from './App';
import { ROUTE_LIST, type RouteSeoMeta } from './seo/routes';

export interface PrerenderedRouteOutput extends RouteSeoMeta {
  appHtml: string;
}

export function renderAllRoutes(): PrerenderedRouteOutput[] {
  return ROUTE_LIST.map((route) => ({
    ...route,
    appHtml: renderToString(
      <StrictMode>
        <App initialRoute={route.id} isSsr />
      </StrictMode>
    ),
  }));
}
