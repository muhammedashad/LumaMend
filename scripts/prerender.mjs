import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');
const DIST_DIR = path.join(ROOT_DIR, 'dist');
const SSR_DIR = path.join(ROOT_DIR, 'dist-ssr');
const TEMPLATE_PATH = path.join(DIST_DIR, 'index.html');

function resolveSiteUrl() {
  const fromEnv = (
    process.env.VITE_SITE_URL ||
    process.env.SITE_URL ||
    process.env.URL ||
    process.env.DEPLOY_PRIME_URL ||
    ''
  ).trim();
  if (fromEnv) return fromEnv.replace(/\/+$/, '');
  const vercelUrl = (process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL || '').trim();
  if (vercelUrl) {
    return (vercelUrl.startsWith('http') ? vercelUrl : `https://${vercelUrl}`).replace(/\/+$/, '');
  }
  return 'https://lumamend.netlify.app';
}

function escapeAttr(val) {
  return String(val)
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function replaceMeta(html, route, siteUrl) {
  const canonical = `${siteUrl}${route.path === '/' ? '/' : route.path}`;
  const ogImage = `${siteUrl}/lumamend-mark.svg`;
  const titleEsc = escapeAttr(route.title);
  const descEsc = escapeAttr(route.description);
  const kwEsc = escapeAttr(route.keywords);

  let out = html
    .replace(/<title>[\s\S]*?<\/title>/i, `<title>${titleEsc}</title>`)
    .replace(
      /<meta\s+name="description"\s+content="[^"]*"\s*\/?>/i,
      `<meta name="description" content="${descEsc}" />`
    )
    .replace(
      /<meta\s+name="keywords"\s+content="[^"]*"\s*\/?>/i,
      `<meta name="keywords" content="${kwEsc}" />`
    )
    .replace(
      /<link\s+rel="canonical"\s+href="[^"]*"\s*\/?>/i,
      `<link rel="canonical" href="${escapeAttr(canonical)}" />`
    )
    .replace(
      /<meta\s+property="og:title"\s+content="[^"]*"\s*\/?>/i,
      `<meta property="og:title" content="${titleEsc}" />`
    )
    .replace(
      /<meta\s+property="og:description"\s+content="[^"]*"\s*\/?>/i,
      `<meta property="og:description" content="${descEsc}" />`
    )
    .replace(
      /<meta\s+property="og:url"\s+content="[^"]*"\s*\/?>/i,
      `<meta property="og:url" content="${escapeAttr(canonical)}" />`
    )
    .replace(
      /<meta\s+property="og:image"\s+content="[^"]*"\s*\/?>/i,
      `<meta property="og:image" content="${escapeAttr(ogImage)}" />`
    )
    .replace(
      /<meta\s+name="twitter:title"\s+content="[^"]*"\s*\/?>/i,
      `<meta name="twitter:title" content="${titleEsc}" />`
    )
    .replace(
      /<meta\s+name="twitter:description"\s+content="[^"]*"\s*\/?>/i,
      `<meta name="twitter:description" content="${descEsc}" />`
    )
    .replace(
      /<meta\s+name="twitter:image"\s+content="[^"]*"\s*\/?>/i,
      `<meta name="twitter:image" content="${escapeAttr(ogImage)}" />`
    );

  const breadcrumbLd = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      {
        '@type': 'ListItem',
        position: 1,
        name: 'LumaMend Studio',
        item: `${siteUrl}/`,
      },
      ...(route.path !== '/'
        ? [
            {
              '@type': 'ListItem',
              position: 2,
              name: route.navLabel,
              item: canonical,
            },
          ]
        : []),
    ],
  });

  out = out.replace(
    /<\/head>/i,
    `  <script type="application/ld+json">${breadcrumbLd}</script>\n  </head>`
  );
  out = out.replace(/<div id="root">[\s\S]*?<\/div>/i, `<div id="root">${route.appHtml}</div>`);
  return out;
}

async function run() {
  if (!fs.existsSync(TEMPLATE_PATH)) {
    throw new Error(`Missing built index template at ${TEMPLATE_PATH}`);
  }
  const ssrEntryPath = path.join(SSR_DIR, 'entry-server.js');
  if (!fs.existsSync(ssrEntryPath)) {
    throw new Error(`Missing SSR bundle at ${ssrEntryPath}`);
  }

  const templateHtml = fs.readFileSync(TEMPLATE_PATH, 'utf8');
  const ssrMod = await import(pathToFileURL(ssrEntryPath).href);
  const renderedRoutes = ssrMod.renderAllRoutes();
  const siteUrl = resolveSiteUrl();

  for (const route of renderedRoutes) {
    const pageHtml = replaceMeta(templateHtml, route, siteUrl);
    const outFile =
      route.path === '/'
        ? TEMPLATE_PATH
        : path.join(DIST_DIR, route.path.replace(/^\/+/, ''), 'index.html');
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, pageHtml, 'utf8');
  }

  const today = new Date().toISOString().slice(0, 10);
  const sitemapXml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${renderedRoutes
  .map(
    (r) => `  <url>
    <loc>${escapeAttr(`${siteUrl}${r.path === '/' ? '/' : r.path}`)}</loc>
    <lastmod>${today}</lastmod>
    <changefreq>${r.changefreq}</changefreq>
    <priority>${r.priority}</priority>
  </url>`
  )
  .join('\n')}
</urlset>
`;

  const robotsTxt = `User-agent: *
Allow: /

Sitemap: ${siteUrl}/sitemap.xml
`;

  fs.writeFileSync(path.join(DIST_DIR, 'sitemap.xml'), sitemapXml, 'utf8');
  fs.writeFileSync(path.join(DIST_DIR, 'robots.txt'), robotsTxt, 'utf8');
  fs.rmSync(SSR_DIR, { recursive: true, force: true });
  console.log(`Prerendered ${renderedRoutes.length} routes + sitemap.xml + robots.txt for ${siteUrl}`);
}

await run();
