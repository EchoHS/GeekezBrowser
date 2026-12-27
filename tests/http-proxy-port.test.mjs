import assert from 'node:assert/strict';
import test from 'node:test';
import { generateXrayConfig, parseProxyLink } from '../src/main/utils.js';

test('HTTP proxy URLs keep explicit ports and use the scheme default when omitted', () => {
    const cases = [
        ['http://proxy.example:80', 80],
        ['http://proxy.example', 80],
        ['http://proxy.example:8080', 8080],
        ['http://[2001:db8::1]:80', 80],
        ['https://proxy.example:443', 443],
        ['https://proxy.example', 443],
        ['HTTPS://proxy.example:8443', 8443],
        ['http://proxy.example:65535', 65535]
    ];

    for (const [link, port] of cases) {
        const outbound = parseProxyLink(link, 'proxy_test');
        assert.equal(outbound.protocol, 'http', link);
        assert.equal(outbound.settings.port, port, link);
    }
});

test('HTTPS proxy URLs enable TLS for the connection to the proxy server', () => {
    const config = generateXrayConfig('https://main.example:443', 10800, {
        preProxies: [{ url: 'socks5://pre.example:1080' }]
    });
    const main = config.outbounds.find(outbound => outbound.tag === 'proxy_main');
    assert.equal(main.streamSettings.network, 'tcp');
    assert.equal(main.streamSettings.security, 'tls');
    assert.equal(main.streamSettings.sockopt.dialerProxy, 'proxy_pre');
    assert.equal(parseProxyLink('http://main.example:80', 'proxy_test').streamSettings, undefined);
});

test('HTTP proxy URLs reject invalid ports and unsupported schemes', () => {
    assert.throws(() => parseProxyLink('http://proxy.example:0', 'proxy_test'), /Invalid HTTP proxy port/);
    assert.throws(() => parseProxyLink('http://proxy.example:65536', 'proxy_test'), /Invalid URL/);
    assert.throws(() => parseProxyLink('httpx://proxy.example:80', 'proxy_test'), /Unsupported protocol/);
});

test('serialized HTTP outbounds retain credentials and default ports on both sides of a chain', () => {
    const config = generateXrayConfig('http://test-user:test-pass@main.example:80', 10800, {
        preProxies: [{ url: 'http://pre.example:80' }]
    });
    const { outbounds } = JSON.parse(JSON.stringify(config));
    const main = outbounds.find(outbound => outbound.tag === 'proxy_main');
    const pre = outbounds.find(outbound => outbound.tag === 'proxy_pre');

    assert.deepEqual(main.settings, { address: 'main.example', port: 80, user: 'test-user', pass: 'test-pass' });
    assert.deepEqual(pre.settings, { address: 'pre.example', port: 80 });
    assert.equal(main.streamSettings.sockopt.dialerProxy, 'proxy_pre');
    assert.equal('proxySettings' in main, false);
    assert.equal('dns' in config, false);
});

test('SOCKS proxy URLs with an explicit port 80 retain their protocol and port', () => {
    const outbound = parseProxyLink('socks5://proxy.example:80', 'proxy_test');
    assert.equal(outbound.protocol, 'socks');
    assert.deepEqual(outbound.settings, { address: 'proxy.example', port: 80 });
});
