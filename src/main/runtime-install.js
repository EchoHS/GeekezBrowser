const path = require('path');
const fs = require('fs-extra');
const { createHash } = require('node:crypto');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { getManagedChromiumPath, getManagedChromiumBuildId, canLaunch } = require('./chromium-path');
const { resolveXrayAssetName } = require('./xray-assets');

const XRAY_VERSION = 'v26.12.22';
const CHROME_VERSION = '150.0.7871.115';
const LINUX_ARM64_CHROME_VERSION = '153.0.8010.5';
const CHROME_MIRROR = 'https://npmmirror.com/mirrors/chrome-for-testing';
const CHROME_DOWNLOAD_ROOT = 'https://storage.googleapis.com/chrome-for-testing-public';
const GITHUB_DOWNLOAD_MIRROR = 'https://gh-proxy.com/';
const GEO_FILES = ['geoip.dat', 'geosite.dat'];

async function checkNetwork(fetch = globalThis.fetch) {
    try {
        // Match setup.js: use Google reachability to select the download route.
        const response = await fetch('https://www.google.com', {
            redirect: 'manual',
            signal: AbortSignal.timeout(3000)
        });
        await response.body?.cancel();
        return response.status >= 200 && response.status < 400;
    } catch {
        return false;
    }
}

function githubDownloadUrl(url, useMirror) {
    return useMirror ? GITHUB_DOWNLOAD_MIRROR + url : url;
}

function runtimePaths(userData, platform = process.platform, arch = process.arch) {
    const target = `${platform}-${arch}`;
    const root = path.join(userData, 'runtime', target);
    const bin = path.join(root, 'bin');
    const binDir = path.join(bin, target);
    const exe = platform === 'win32' ? 'xray.exe' : 'xray';
    return { root, puppeteer: path.join(root, 'puppeteer'), bin, binDir, binary: path.join(binDir, exe), target, exe };
}

function isNonemptyFile(file) {
    try {
        const stat = fs.statSync(file);
        return stat.isFile() && stat.size > 0;
    } catch {
        return false;
    }
}

function hasXray(binary, assets) {
    return canLaunch(binary) && isNonemptyFile(binary) &&
        GEO_FILES.every(file => isNonemptyFile(path.join(assets, file)));
}

function missingRuntimes(paths) {
    return [
        ...(!getManagedChromiumPath(paths.puppeteer) ? ['chromium'] : []),
        ...(!hasXray(paths.binary, paths.bin) ? ['xray'] : [])
    ];
}

function chromiumBuildId() {
    return process.platform === 'linux' && process.arch === 'arm64'
        ? LINUX_ARM64_CHROME_VERSION : CHROME_VERSION;
}

function pendingRuntimes(paths) {
    const pending = missingRuntimes(paths);
    const executable = getManagedChromiumPath(paths.puppeteer);
    if (executable) {
        const installed = getManagedChromiumBuildId(paths.puppeteer, executable);
        if (installed && installed.localeCompare(chromiumBuildId(), 'en', { numeric: true }) < 0) {
            pending.unshift('chromium');
        }
    }
    return pending;
}

async function withStaging(root, operation) {
    await fs.ensureDir(root);
    const staging = await fs.mkdtemp(path.join(root, '.install-'));
    try {
        return await operation(staging);
    } finally {
        await fs.remove(staging).catch(error => console.warn('[Runtime] Staging cleanup failed:', error.message));
    }
}

async function activateRuntime(staged, destination) {
    const backup = destination + '.previous';
    const hadPrevious = await fs.pathExists(destination);
    if (hadPrevious) await fs.rename(destination, backup);
    try {
        await fs.rename(staged, destination);
    } catch (error) {
        if (hadPrevious) await fs.rename(backup, destination);
        throw error;
    }
    await fs.remove(backup).catch(error => console.warn('[Runtime] Backup cleanup failed:', error.message));
}

async function recoverRuntimeFiles(paths) {
    // The application instance lock is held before removing interrupted installs.
    const entries = await fs.readdir(paths.root).catch(error => {
        if (error.code === 'ENOENT') return [];
        throw error;
    });
    await Promise.all(entries.filter(entry => /^\.install-[a-zA-Z0-9]+$/.test(entry))
        .map(entry => fs.remove(path.join(paths.root, entry))));

    for (const destination of [paths.puppeteer, paths.bin]) {
        const previous = destination + '.previous';
        if (!(await fs.pathExists(previous))) continue;
        if (await fs.pathExists(destination)) await fs.remove(previous);
        else await fs.rename(previous, destination);
    }

    const backup = paths.binary + '.old';
    if (!canLaunch(paths.binary) && canLaunch(backup)) {
        await fs.remove(paths.binary);
        await fs.rename(backup, paths.binary);
    }
}

async function migrateRuntimes(paths, sources) {
    for (const source of sources) {
        for (const component of missingRuntimes(paths)) {
            try {
                if (component === 'chromium') {
                    const sourceRoot = path.join(source, 'puppeteer');
                    const executable = getManagedChromiumPath(sourceRoot);
                    if (!executable) continue;
                    const versionFolder = path.join(...path.relative(sourceRoot, executable).split(path.sep).slice(0, 2));
                    await withStaging(paths.root, async staging => {
                        await fs.copy(path.join(sourceRoot, versionFolder), path.join(staging, versionFolder), { preserveTimestamps: true });
                        if (!getManagedChromiumPath(staging)) throw new Error('Copied Chromium executable is missing');
                        await activateRuntime(staging, paths.puppeteer);
                    });
                } else {
                    const sourceBin = path.join(source, 'bin');
                    const candidates = [path.join(sourceBin, paths.target, paths.exe), path.join(sourceBin, paths.exe)];
                    const binary = candidates.find(candidate => hasXray(candidate, sourceBin));
                    if (!binary) continue;
                    await withStaging(paths.root, async staging => {
                        const stageBin = path.join(staging, 'bin');
                        const stageBinary = path.join(stageBin, paths.target, paths.exe);
                        await fs.copy(binary, stageBinary);
                        for (const file of GEO_FILES) await fs.copy(path.join(sourceBin, file), path.join(stageBin, file));
                        if (!hasXray(stageBinary, stageBin)) throw new Error('Copied Xray installation is incomplete');
                        await activateRuntime(stageBin, paths.bin);
                    });
                }
            } catch (error) {
                console.warn(`[Runtime] Could not reuse ${component}:`, error.message);
            }
        }
    }
}

async function downloadXrayZip(fetch, url, archive, { onProgress, integrity, routeSignal, connectTimeoutMs = 60000 }) {
    const idle = new AbortController();
    const onTimeout = () => idle.abort(new Error('Xray download stalled'));
    let timer = setTimeout(onTimeout, connectTimeoutMs);
    const signals = [idle.signal, AbortSignal.timeout(30 * 60 * 1000)];
    if (routeSignal) signals.push(routeSignal);
    const signal = AbortSignal.any(signals);
    try {
        const response = await fetch(url, { signal });
        if (!response.ok || !response.body) {
            await response.body?.cancel();
            throw new Error(`Xray download failed (HTTP ${response.status})`);
        }
        const encoding = response.headers.get('content-encoding');
        const contentLength = !encoding || encoding === 'identity' ? Number(response.headers.get('content-length')) || 0 : 0;
        const total = integrity?.size ?? contentLength;
        const hash = integrity && createHash('sha256');
        let downloaded = 0;
        const progress = new Transform({
            transform(chunk, _encoding, callback) {
                if (downloaded === 0) {
                    clearTimeout(timer);
                    timer = setTimeout(onTimeout, 60000);
                } else {
                    timer.refresh();
                }
                downloaded += chunk.length;
                if (total && downloaded > total) return callback(new Error('Xray download exceeds expected size'));
                hash?.update(chunk);
                onProgress(downloaded, total);
                callback(null, chunk);
            }
        });
        await pipeline(response.body, progress, fs.createWriteStream(archive), { signal });
        if (!downloaded || (total && downloaded !== total)) throw new Error('Xray download was incomplete');
        if (hash && hash.digest('hex') !== integrity.sha256) throw new Error('Xray download checksum mismatch');
    } catch (error) {
        if (signal.aborted) throw signal.reason;
        throw error;
    } finally {
        clearTimeout(timer);
    }
}

async function stageXray(paths, staging, version, {
    mirror = '', fetch = globalThis.fetch, extractZip, getXrayVersion, onProgress, onDownloaded,
    integrity, routeSignal, connectTimeoutMs
}) {
    const asset = resolveXrayAssetName();
    if (!asset) throw new Error(`Xray is unavailable for ${paths.target}`);
    const archive = path.join(staging, 'xray.zip');
    const url = `https://github.com/XTLS/Xray-core/releases/download/${version}/${asset}`;
    await downloadXrayZip(fetch, mirror + url, archive, { onProgress, integrity, routeSignal, connectTimeoutMs });
    routeSignal?.throwIfAborted();
    onDownloaded();

    const stageBin = path.join(staging, 'bin');
    await fs.ensureDir(stageBin);
    await extractZip(archive, stageBin);
    const extracted = path.join(stageBin, paths.exe);
    if (process.platform !== 'win32') await fs.chmod(extracted, 0o755);
    if (!hasXray(extracted, stageBin) || await getXrayVersion(extracted) !== version) {
        throw new Error(`Downloaded Xray does not match ${version} or is missing data files`);
    }
    const binaryDir = path.join(stageBin, paths.target);
    await fs.ensureDir(binaryDir);
    await fs.rename(extracted, path.join(binaryDir, paths.exe));
    return stageBin;
}

async function installRuntime(component, paths, {
    fetch = globalThis.fetch, extractZip, getXrayVersion, report, useMirror = false
}) {
    await withStaging(paths.root, async staging => {
        const onProgress = (downloaded, total) => report({ phase: 'download', downloaded, total });
        const stageComponent = async mirrored => {
            report({ phase: 'download', downloaded: 0, total: 0 });
            if (component === 'chromium') {
                const { install, detectBrowserPlatform } = await import('@puppeteer/browsers');
                const cacheDir = path.join(staging, 'puppeteer');
                const result = await install({
                    cacheDir,
                    browser: 'chrome',
                    buildId: chromiumBuildId(),
                    platform: detectBrowserPlatform(),
                    baseUrl: mirrored ? CHROME_MIRROR : undefined,
                    downloadProgressCallback(downloaded, total) {
                        onProgress(downloaded, total);
                        if (total > 0 && downloaded >= total) report({ phase: 'install' });
                    }
                });
                report({ phase: 'install' });
                if (!canLaunch(result.executablePath) || !getManagedChromiumPath(cacheDir)) {
                    throw new Error('Chromium installation is incomplete');
                }
                return cacheDir;
            }

            return stageXray(paths, staging, XRAY_VERSION, {
                mirror: mirrored ? GITHUB_DOWNLOAD_MIRROR : '', fetch, extractZip, getXrayVersion, onProgress,
                onDownloaded: () => report({ phase: 'install' })
            });
        };

        let staged;
        try {
            staged = await stageComponent(useMirror);
        } catch (error) {
            if (!useMirror) throw error;
            console.warn(`[Runtime] ${component} mirror failed, retrying the official source:`, error.message);
            await fs.emptyDir(staging);
            staged = await stageComponent(false);
        }
        await activateRuntime(staged, component === 'chromium' ? paths.puppeteer : paths.bin);
    });
}

module.exports = {
    CHROME_VERSION, LINUX_ARM64_CHROME_VERSION, XRAY_VERSION, CHROME_DOWNLOAD_ROOT, CHROME_MIRROR,
    GITHUB_DOWNLOAD_MIRROR, checkNetwork, githubDownloadUrl, withStaging, stageXray,
    runtimePaths, recoverRuntimeFiles, missingRuntimes, pendingRuntimes, migrateRuntimes, installRuntime
};
