import { defineConfig } from 'vite';

// Where the built site is served; the social preview's absolute URLs are made from it.
const SITE_URL = 'https://alexnajy.github.io/ASCII-Racer/';

export default defineConfig({
  base: './',
  plugins: [{ name: 'site-url', transformIndexHtml: (html) => html.replaceAll('%SITE_URL%', SITE_URL) }],
});
