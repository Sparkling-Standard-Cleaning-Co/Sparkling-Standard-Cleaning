// Static performance and integrity budget checks against the built dist/ output.
// These budgets are pragmatic regression guards, not a Lighthouse certification.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const dist = path.resolve('dist');
const files = [];
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else files.push(full);
  }
}
walk(dist);
function gzipSize(file) {
  return zlib.gzipSync(fs.readFileSync(file)).length;
}
function one(rel) {
  return path.join(dist, rel);
}
const checks = [];
function check(name, ok, detail) {
  checks.push({ name, ok: Boolean(ok), detail });
}
const htmlFiles = files.filter((file) => file.endsWith('.html'));
const jsFiles = files.filter((file) => file.endsWith('.js'));
const cssFiles = files.filter((file) => file.endsWith('.css'));
const totalBytes = files.reduce((sum, file) => sum + fs.statSync(file).size, 0);
const totalJs = jsFiles.reduce((sum, file) => sum + fs.statSync(file).size, 0);
const totalCss = cssFiles.reduce((sum, file) => sum + fs.statSync(file).size, 0);

const home = one('index.html');
const admin = one('admin/index.html');
const portal = one('portal/index.html');
check('homepage HTML gzip <= 30 KB', fs.existsSync(home) && gzipSize(home) <= 30 * 1024, `${home}: ${fs.existsSync(home) ? gzipSize(home) : 'missing'} bytes gzip`);
check('admin HTML gzip <= 45 KB', fs.existsSync(admin) && gzipSize(admin) <= 45 * 1024, `${admin}: ${fs.existsSync(admin) ? gzipSize(admin) : 'missing'} bytes gzip`);
check('portal HTML gzip <= 22 KB', fs.existsSync(portal) && gzipSize(portal) <= 22 * 1024, `${portal}: ${fs.existsSync(portal) ? gzipSize(portal) : 'missing'} bytes gzip`);
check('total JavaScript <= 9 MB raw', totalJs <= 9 * 1024 * 1024, `${totalJs} bytes`);
check('total CSS <= 1 MB raw', totalCss <= 1024 * 1024, `${totalCss} bytes`);
check('largest asset <= 2 MB', Math.max(...files.map((file) => fs.statSync(file).size)) <= 2 * 1024 * 1024);
check('total built output <= 30 MB', totalBytes <= 30 * 1024 * 1024, `${totalBytes} bytes`);
const inlineScriptPages = htmlFiles.filter((file) => {
  const html = fs.readFileSync(file, 'utf8');
  const matches = [...html.matchAll(/<script(?![^>]*\bsrc=)([^>]*)>/g)];
  return matches.some((match) => !/application\/ld\+json/.test(match[1] ?? ''));
});
check('no inline executable scripts in built pages (CSP)', inlineScriptPages.length === 0, inlineScriptPages.map((file) => path.relative(dist, file)).join(', '));
check('critical HTML pages are present', [home, admin, portal, one('estimate/residential/index.html'), one('employee/index.html'), one('careers/index.html')].every((file) => fs.existsSync(file)));
console.log(JSON.stringify({ generatedAt: new Date().toISOString(), pages: htmlFiles.length, jsFiles: jsFiles.length, cssFiles: cssFiles.length, totalBytes, totalJs, totalCss, checks }, null, 2));
const failed = checks.filter((entry) => !entry.ok);
if (failed.length) {
  console.error(`Performance budget failed: ${failed.length} check(s)`);
  process.exitCode = 1;
} else {
  console.log(`PERFORMANCE BUDGET PASSED: ${checks.length} checks across ${htmlFiles.length} built pages.`);
}