// Copies src/assets into dist/src/assets so Vercel serves images that the app references by
// "/src/assets/..." path straight from its CDN instead of proxying them to the (sleeping) Render API.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const from = path.join(root, 'src', 'assets');
const to = path.join(root, 'dist', 'src', 'assets');
if (!fs.existsSync(path.join(root, 'dist'))) {
  console.error('[copy-static-assets] dist/ not found; run vite build first.');
  process.exit(1);
}
fs.cpSync(from, to, { recursive: true });
console.log(`[copy-static-assets] copied ${from} -> ${to}`);
