import fs from 'fs';
import path from 'path';

function copyDirSync(src, dest) {
  if (!fs.existsSync(src)) return;
  if (!fs.existsSync(dest)) fs.mkdirSync(dest, { recursive: true });

  const entries = fs.readdirSync(src, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);

    if (entry.isDirectory()) {
      copyDirSync(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function copyFileSync(src, dest) {
  if (fs.existsSync(src)) {
    const destDir = path.dirname(dest);
    if (!fs.existsSync(destDir)) fs.mkdirSync(destDir, { recursive: true });
    fs.copyFileSync(src, dest);
  }
}

const distDir = path.resolve('dist');
if (!fs.existsSync(distDir)) {
  fs.mkdirSync(distDir, { recursive: true });
}

// 1. Copy full assets directory (logos, icons, SVGs)
copyDirSync('assets', path.join(distDir, 'assets'));

// 2. Copy full js directory (charts, auth, admin, referral, smtp, ai)
copyDirSync('js', path.join(distDir, 'js'));

// 3. Copy full css directory
copyDirSync('css', path.join(distDir, 'css'));

// 4. Copy admin and dashboard redirect views
copyDirSync('admin', path.join(distDir, 'admin'));
copyDirSync('dashboard', path.join(distDir, 'dashboard'));
copyDirSync('functions', path.join(distDir, 'functions'));
copyDirSync('api', path.join(distDir, 'api'));
copyDirSync('server', path.join(distDir, 'server'));

// 5. Copy extra HTML and hosting config files
copyFileSync('email-preview.html', path.join(distDir, 'email-preview.html'));
copyFileSync('_redirects', path.join(distDir, '_redirects'));
copyFileSync('_headers', path.join(distDir, '_headers'));
copyFileSync('vercel.json', path.join(distDir, 'vercel.json'));

console.log('✓ Cloudflare Pages dist directory assembled with all assets, JS engines, and redirect rules.');
