import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const sourceRoot = process.env.MYWORD_SOURCE ?? root;
const benchmark = process.argv.includes('--benchmark');
const scenario = benchmark ? 'performance-browser.mjs' : 'browser-scenarios.mjs';
const entry = (await readFile(join(sourceRoot, 'index.html'), 'utf8'))
    .replace(/<script src="https:[^"]+"><\/script>/, '')
    .replace(/<script type="importmap">[\s\S]*?<\/script>/,
        '<script type="importmap">{"imports":{"firebase/app":"/tests/firestore-mock.mjs","firebase/firestore":"/tests/firestore-mock.mjs","firebase/auth":"/tests/auth-mock.mjs"}}</script>')
    .replace(/<script type="module">\s*window\.firebaseConfig[\s\S]*?<\/script>/, '')
    .replace('</body>', `<script type="module" src="/tests/${scenario}"></script></body>`);
const files = new Set([
    'app.js', 'db.js', 'phrases.js', 'preferences.js', 'review-calendar.js',
    'review-groups.js', 'review-meta.js', 'review-scheduler.js', 'settings.js',
    'auth.js', 'learning-session.js', 'data-sync.js', 'security-render.js', 'import-ui.js', 'import-plan.js', 'tests/auth-mock.mjs',
    'styles.css', 'ui.js', 'analytics-extra.js', 'tests/firestore-mock.mjs',
    'tests/browser-scenarios.mjs', 'tests/performance-browser.mjs', 'tests/performance-data.mjs'
]);
let receiveBenchmark;
const server = createServer(async (request, response) => {
    const path = new URL(request.url, 'http://localhost').pathname.slice(1);
    response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'");
    if (benchmark && path === 'benchmark-result' && request.method === 'POST') {
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        response.writeHead(204).end();
        receiveBenchmark?.(JSON.parse(Buffer.concat(chunks).toString()));
    } else if (!path) {
        response.setHeader('Content-Type', 'text/html');
        response.end(entry);
    } else if (path === 'firebase-owner.js') {
        response.setHeader('Content-Type', 'text/javascript');
        response.end("export const ownerUid = 'test-owner';");
    } else if (files.has(path)) {
        response.setHeader('Content-Type', path.endsWith('.css') ? 'text/css' : 'text/javascript');
        response.end(await readFile(join(path.startsWith('tests/') ? root : sourceRoot, path)));
    } else {
        response.writeHead(404).end();
    }
});
await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
const profile = await mkdtemp(join(tmpdir(), 'myword-browser-'));
try {
    for (const width of benchmark ? [1280] : [500, 1280]) {
        const chrome = spawn(process.env.CHROME ?? 'google-chrome', [
            '--headless', '--no-sandbox', '--disable-gpu', '--disable-background-networking',
            '--no-first-run', '--no-default-browser-check', `--user-data-dir=${profile}`,
            `--window-size=${width},820`, ...(benchmark ? ['--enable-precise-memory-info'] : ['--virtual-time-budget=15000', '--dump-dom']),
            `http://127.0.0.1:${server.address().port}/`
        ]);
        let output = '';
        chrome.stdout.on('data', data => { output += data; });
        chrome.stderr.pipe(process.stderr, { end: false });
        const timeout = setTimeout(() => chrome.kill(), benchmark ? 120000 : 25000);
        const closed = new Promise((resolve, reject) => chrome.on('error', reject).on('close', resolve));
        if (benchmark) {
            const report = await Promise.race([closed.then(() => null), new Promise(resolve => { receiveBenchmark = resolve; })]);
            chrome.kill();
            await closed;
            clearTimeout(timeout);
            if (!report || report.error) throw new Error(report?.error ?? 'Benchmark browser exited.');
            console.log(JSON.stringify(report));
            continue;
        }
        const code = await closed;
        clearTimeout(timeout);
        const result = output.match(/<output id="browser-result">([\s\S]*?)<\/output>/)?.[1];
        if (code || result !== 'PASS') throw new Error(`Browser width ${width}: ${result ?? 'no result'} (exit ${code})`);
        console.log(`Browser scenario passed at requested width ${width}px.`);
    }
} finally {
    server.close();
    await rm(profile, { recursive: true, force: true });
}
