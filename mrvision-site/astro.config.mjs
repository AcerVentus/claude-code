import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';

// Static build: every page is plain HTML, so there is no server-side CMS to patch.
export default defineConfig({
  site: 'https://www.mrvpl.com',
  trailingSlash: 'always',
  build: { format: 'directory' },
  prefetch: { prefetchAll: true, defaultStrategy: 'hover' },
  integrations: [sitemap()],
});
