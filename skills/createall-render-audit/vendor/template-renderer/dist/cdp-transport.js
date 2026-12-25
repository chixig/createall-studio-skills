import { homedir } from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { constants, rmSync } from 'node:fs';
import { access, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, win32 } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
export const DEFAULT_CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
export function getBrowserExecutableCandidates(platform = process.platform) {
    switch (platform) {
        case 'darwin': return [DEFAULT_CHROME_PATH, '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
            '/Applications/Chromium.app/Contents/MacOS/Chromium'];
        case 'win32': {
            const main = process.env.PROGRAMFILES || 'C:\\Program Files';
            const x86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
            const local = process.env.LOCALAPPDATA || win32.join(process.env.USERPROFILE || homedir(), 'AppData', 'Local');
            return [...[main, x86, local].map(dir => win32.join(dir, 'Google', 'Chrome', 'Application', 'chrome.exe')),
                ...[x86, main].map(dir => win32.join(dir, 'Microsoft', 'Edge', 'Application', 'msedge.exe'))];
        }
        case 'linux': return ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge'];
        default: return [];
    }
}
export async function resolveBrowserExecutablePath(override) {
    const explicit = override ?? process.env.CREATEALL_CHROME_PATH;
    const candidates = explicit === undefined ? getBrowserExecutableCandidates() : [explicit];
    for (const file of candidates) {
        try {
            await access(file, process.platform === 'win32' ? constants.F_OK : constants.X_OK);
            if (!(await stat(file)).isFile())
                throw new Error('Expected a browser executable file');
            return resolve(file);
        }
        catch (error) {
            if (explicit !== undefined)
                throw new Error(`Chrome executable missing or inaccessible: ${file}`, { cause: error });
        }
    }
    throw new Error('No local Chrome, Edge or Chromium found. Set CREATEALL_CHROME_PATH.');
}
export function parseDevToolsActivePort(content) {
    const match = /^(\d{1,5})\r?\n(\/devtools\/browser\/[\w-]+)$/.exec(content.trim());
    const port = Number(match?.[1]);
    if (!match || !(port > 0 && port <= 65535))
        throw new Error('Invalid DevToolsActivePort');
    return `ws://127.0.0.1:${port}${match[2]}`;
}
export function isAllowedOfflineUrl(url) {
    try {
        const { protocol, hostname } = new URL(url);
        return protocol === 'data:' || protocol === 'about:' || (protocol === 'file:' && !hostname);
    }
    catch {
        return false;
    }
}
class CdpClient {
    socket;
    timeoutMs;
    next = 0;
    pending = new Map();
    failure;
    blockedRequests = [];
    constructor(socket, timeoutMs) {
        this.socket = socket;
        this.timeoutMs = timeoutMs;
        socket.addEventListener('close', () => this.abort(new Error('Chrome CDP disconnected')));
        socket.addEventListener('error', () => this.abort(new Error('Chrome CDP WebSocket error')));
        socket.addEventListener('message', event => {
            try {
                const message = JSON.parse(String(event.data));
                if ('id' in message) {
                    const entry = this.pending.get(message.id);
                    if (!entry)
                        return;
                    clearTimeout(entry.timer);
                    this.pending.delete(message.id);
                    if (message.error)
                        entry.reject(new Error(entry.method + ': ' + message.error.message));
                    else
                        entry.resolve(message.result);
                }
                else if (message.method === 'Fetch.requestPaused') {
                    const { requestId, request: { url } } = message.params;
                    const allowed = isAllowedOfflineUrl(url);
                    if (!allowed)
                        this.blockedRequests.push(url);
                    const reply = allowed ? this.call('Fetch.continueRequest', { requestId }, message.sessionId)
                        : this.call('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }, message.sessionId);
                    void reply.catch((error) => this.abort(error));
                }
            }
            catch (error) {
                this.abort(new Error('Malformed Chrome CDP response', { cause: error }));
            }
        });
    }
    abort(error) {
        this.failure ??= error;
        for (const request of this.pending.values()) {
            clearTimeout(request.timer);
            request.reject(this.failure);
        }
        this.pending.clear();
        if (this.socket.readyState < WebSocket.CLOSING)
            this.socket.close();
    }
    close() { this.abort(new Error('Chrome session closed')); }
    call = (method, params, sessionId, timeout = this.timeoutMs) => new Promise((resolve, reject) => {
        if (this.failure || this.socket.readyState !== WebSocket.OPEN) {
            reject(this.failure ?? new Error('Chrome CDP not connected'));
            return;
        }
        const id = ++this.next;
        const timer = setTimeout(() => {
            this.pending.delete(id);
            reject(new Error(`Chrome CDP timeout: ${method} (${timeout}ms)`));
        }, timeout);
        this.pending.set(id, { method, resolve: value => resolve(value), reject, timer });
        try {
            this.socket.send(JSON.stringify({ id, method, params, sessionId }));
        }
        catch (error) {
            clearTimeout(timer);
            this.pending.delete(id);
            reject(error);
        }
    });
}
async function connect(url, timeout) {
    const socket = new WebSocket(url);
    const client = new CdpClient(socket, timeout);
    try {
        await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('Chrome CDP connection timeout')), timeout);
            socket.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
            const fail = () => { clearTimeout(timer); reject(new Error('Chrome CDP connection failed')); };
            socket.addEventListener('error', fail, { once: true });
            socket.addEventListener('close', fail, { once: true });
        });
        return client;
    }
    catch (error) {
        client.close();
        throw error;
    }
}
export function checkDimensions(width, height) {
    if (!Number.isSafeInteger(width) || width < 1 || width > 4000 ||
        !Number.isSafeInteger(height) || height < 1 || height > 4000) {
        throw new RangeError('Invalid snapshot dimensions (maximum 4000px). Use banded slicing.');
    }
}
async function visit(client, file, width, timeout, use) {
    const { browserContextId } = await client.call('Target.createBrowserContext', { disposeOnDetach: true });
    try {
        const { targetId } = await client.call('Target.createTarget', { url: 'about:blank', browserContextId });
        const { sessionId } = await client.call('Target.attachToTarget', { targetId, flatten: true });
        const send = (method, params) => client.call(method, params, sessionId);
        await send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
        await send('Page.enable', {});
        await send('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: false });
        await send('Emulation.setScrollbarsHidden', { hidden: true });
        const page = {
            async evaluate(expression) {
                const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
                if (exceptionDetails)
                    throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
                return result.value;
            },
            async capture(y, height, format = 'png') {
                checkDimensions(width, height);
                const { data } = await send('Page.captureScreenshot', { format, captureBeyondViewport: true,
                    clip: { x: 0, y, width, height, scale: 1 } });
                return data;
            },
        };
        const url = pathToFileURL(file).href;
        const { errorText } = await send('Page.navigate', { url });
        if (errorText)
            throw new Error('Chrome navigation failed: ' + errorText);
        const until = Date.now() + timeout;
        // A response to Page.navigate can precede the new execution context.
        while (true) {
            try {
                if (await page.evaluate(`location.href === ${JSON.stringify(url)} && document.readyState === "complete"`))
                    break;
            }
            catch (error) {
                if (!(error instanceof Error && /context was destroyed|Cannot find context/i.test(error.message)))
                    throw error;
            }
            if (Date.now() >= until)
                throw new Error('Chrome document load timeout');
            await delay(25);
        }
        await page.evaluate(`(async () => {
      await document.fonts.ready;
      await Promise.allSettled(Array.from(document.images, img => img.decode()));
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    })()`);
        return await use(page);
    }
    finally {
        await client.call('Target.disposeBrowserContext', { browserContextId });
    }
}
export async function startChrome(options) {
    const { width = 750, timeoutMs = 45000 } = options;
    checkDimensions(width, 1000);
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0)
        throw new Error('Invalid Chrome timeout');
    const executablePath = await resolveBrowserExecutablePath(options.executablePath);
    const windows = process.platform === 'win32';
    const dir = await mkdtemp(join(tmpdir(), 'p03-chrome-'));
    const args = ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
        '--disable-extensions', '--disable-sync', '--disable-background-networking', '--disable-component-update',
        '--disable-dev-shm-usage', '--disable-breakpad', '--disable-default-apps', '--disable-crash-reporter',
        '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--no-proxy-server',
        '--host-resolver-rules=MAP * ~NOTFOUND', '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1',
        '--user-data-dir=' + dir, `--window-size=${width},1000`, 'about:blank'];
    // Own a separate POSIX process group. Never signal a user's existing Chrome.
    const launch = () => spawn(executablePath, args, { detached: !windows, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let child;
    try {
        child = launch();
    }
    catch (error) {
        await rm(dir, { recursive: true, force: true });
        throw error;
    }
    const pid = child.pid;
    let exited = false, stderr = '', launchError;
    child.once('error', error => { launchError = error; });
    child.once('exit', () => { exited = true; });
    child.stderr.on('data', (chunk) => { stderr = (stderr + chunk.toString()).slice(-4096); });
    function signal(sig) {
        if (!pid)
            return false;
        if (windows) {
            if (exited || child.exitCode !== null || child.signalCode !== null)
                return false;
            if (sig === 0)
                return true;
            if (sig === 'SIGTERM')
                return child.kill();
            return spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 5000 }).status === 0;
        }
        try {
            return process.kill(-pid, sig);
        }
        catch (error) {
            const code = error.code;
            if (code === 'ESRCH')
                return false;
            if (code === 'EPERM') {
                if (exited || child.exitCode !== null || child.signalCode !== null)
                    return false;
                try {
                    return process.kill(pid, sig);
                }
                catch (inner) {
                    const innerCode = inner.code;
                    if (innerCode === 'ESRCH' || (innerCode === 'EPERM' && sig === 0))
                        return false;
                    throw inner;
                }
            }
            throw error;
        }
    }
    function onExit() {
        try {
            signal('SIGKILL');
        }
        finally {
            rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
        }
    }
    process.once('exit', onExit);
    let client;
    async function waitForGroup(ms) {
        const until = Date.now() + ms;
        while (signal(0)) {
            if (Date.now() >= until)
                return false;
            await delay(40);
        }
        return true;
    }
    async function destroy() {
        try {
            // Page contexts have been disposed. Browser.close needs the browser socket still open.
            if (client) {
                try {
                    await client.call('Browser.close', {}, undefined, 1500);
                }
                catch { /* Chrome can close the socket before replying. Check the process group below. */ }
                finally {
                    client.close();
                }
            }
            if (!await waitForGroup(350)) {
                signal('SIGTERM');
                if (!await waitForGroup(2000)) {
                    signal('SIGKILL');
                    if (!await waitForGroup(2000))
                        throw new Error('Chrome process group still alive: ' + pid);
                }
            }
        }
        finally {
            child.stderr.destroy();
            await rm(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
            if (!signal(0))
                process.removeListener('exit', onExit);
        }
    }
    try {
        const deadline = Date.now() + timeoutMs;
        while (!client) {
            if (launchError)
                throw launchError;
            if (exited || Date.now() >= deadline) {
                const reason = exited ? child.signalCode ?? 'exit ' + child.exitCode : 'timeout';
                throw new Error(`Chrome startup failed (${reason}): ${stderr}`);
            }
            let url;
            try {
                url = parseDevToolsActivePort(await readFile(join(dir, 'DevToolsActivePort'), 'utf8'));
            }
            catch {
                await delay(40);
                continue;
            } // File creation and both lines need not be atomic.
            client = await connect(url, timeoutMs);
        }
        const connection = client;
        let sequence = 0, closing;
        return {
            blockedRequests: connection.blockedRequests,
            async page(html, pageWidth, use) {
                if (closing)
                    throw new Error('Chrome session closed');
                checkDimensions(pageWidth, 1000);
                const file = join(dir, 'task-' + ++sequence + '.html');
                try {
                    await writeFile(file, html, { flag: 'wx', mode: 0o600 });
                    return await visit(connection, file, pageWidth, timeoutMs, use);
                }
                finally {
                    await rm(file, { force: true });
                }
            },
            close: () => closing ??= destroy(),
        };
    }
    catch (error) {
        await destroy();
        throw error;
    }
}
//# sourceMappingURL=cdp-transport.js.map