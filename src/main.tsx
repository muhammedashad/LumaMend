import { StrictMode } from 'react';
import { createRoot, hydrateRoot } from 'react-dom/client';
import './index.css';
import App from './App';
import { isPublicDocRoute, pathToRouteId } from './seo/routes';

const rootEl = document.getElementById('root')!;
const initialRoute = pathToRouteId(window.location.pathname);
const hasPrerenderedContent =
  rootEl.hasChildNodes() && (initialRoute === 'home' || isPublicDocRoute(initialRoute));

if (hasPrerenderedContent) {
  hydrateRoot(
    rootEl,
    <StrictMode>
      <App initialRoute={initialRoute} />
    </StrictMode>
  );
} else {
  createRoot(rootEl).render(
    <StrictMode>
      <App />
    </StrictMode>
  );
}
