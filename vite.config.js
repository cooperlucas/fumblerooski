import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

// base './' so the built files work from the iPhone app's folder too. The website gives every screen a real address
// (/game/cfb/401769072), so its page says <base href="/">: the ./files then load from the top however deep the address.
// The demo-locked build can sit in a subfolder and keeps #/ routes, so it goes without.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const demo = (env.VITE_FORCE_DEMO || process.env.VITE_FORCE_DEMO) === '1';
  return {
    plugins: [react(), { name: 'root-base', transformIndexHtml: (html) => (demo ? html : html.replace('<head>', '<head>\n  <base href="/">')) }],
    base: './',
  };
});
