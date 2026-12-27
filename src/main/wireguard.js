import { isIP } from 'node:net';
import { domainToASCII, URL } from 'node:url';

function parseKey(value, field) {
    if (/^[\da-f]{64}$/i.test(value)) return value;
    if (/^[\w+/-]{43}=?$/.test(value)) {
        return Buffer.from(value, 'base64').toString('base64');
    }
    throw new Error(`Invalid WireGuard ${field}`);
}

function parseNumber(value, field, min, max) {
    const number = Number(value);
    if (!/^\d+$/.test(value) || number < min || number > max) {
        throw new Error(`Invalid WireGuard ${field}`);
    }
    return number;
}

function splitList(value) {
    return value.split(',').map(item => item.trim());
}

function isInterfaceAddress(value) {
    const [ip, prefix, ...rest] = value.split('/');
    const family = isIP(ip);
    if (!family || rest.length || ip.includes('%')) return false;
    return prefix === undefined || (/^\d{1,3}$/.test(prefix) && Number(prefix) <= (family === 4 ? 32 : 128));
}

export function parseWireGuardLink(link, tag) {
    if (link.includes('\t')) throw new Error('Invalid WireGuard link');
    let url;
    let privateKey;
    try {
        url = new URL(link);
        privateKey = decodeURIComponent(url.username);
    } catch {
        throw new Error('Invalid WireGuard link');
    }

    const host = domainToASCII(url.hostname);
    if (!host || !url.port || url.port === '0' || url.password || (url.pathname && url.pathname !== '/')) {
        throw new Error('Invalid WireGuard endpoint');
    }

    const params = url.searchParams;
    const secretKey = parseKey(privateKey, 'private key');
    // Accept literal '+' in base64 keys as well as v2rayN's percent encoding.
    const publicKey = parseKey(params.get('publickey')?.replaceAll(' ', '+') ?? '', 'publickey');
    const peer = { endpoint: `${host}:${url.port}`, publicKey };
    const address = splitList(params.get('address') ?? '172.16.0.2/32');
    if (!address.every(isInterfaceAddress)) throw new Error('Invalid WireGuard address');

    const mtu = params.get('mtu');
    const settings = {
        secretKey,
        address,
        peers: [peer],
        mtu: mtu ? parseNumber(mtu, 'mtu', 1, 65535) : 1280,
        noKernelTun: true
    };
    const preSharedKey = params.get('presharedkey');
    if (preSharedKey) peer.preSharedKey = parseKey(preSharedKey.replaceAll(' ', '+'), 'presharedkey');

    const reserved = params.get('reserved');
    if (reserved) {
        const bytes = splitList(reserved);
        if (bytes.length !== 3) throw new Error('Invalid WireGuard reserved bytes');
        settings.reserved = bytes.map(byte => parseNumber(byte, 'reserved bytes', 0, 255));
    }

    const dns = params.get('dns');
    if (dns) {
        const servers = splitList(dns);
        if (!servers.every(ip => isIP(ip) && !ip.includes('%'))) throw new Error('Invalid WireGuard dns');
        settings.remoteDNS = servers;
    }

    return { tag, protocol: 'wireguard', settings };
}
