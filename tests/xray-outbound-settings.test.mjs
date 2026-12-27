import assert from 'node:assert/strict';
import test from 'node:test';
import { generateXrayConfig, parseProxyLink } from '../src/main/utils.js';

const id = 'e64d1111-1111-4222-8323-bbbbbbbbbbbb';
const vmess = Buffer.from(JSON.stringify({ add: 'node.example', port: '443', id, scy: 'none', tls: 'tls' })).toString('base64');
const socksAuth = Buffer.from('fixture:pass').toString('base64');

test('proxy tests and environment chains share flat Xray outbound settings', () => {
    const cases = [
        ['vmess://' + vmess, 'vmess', { id, security: 'auto' }],
        [`vless://${id}@node.example:443?security=tls&flow=xtls-rprx-vision`, 'vless', {
            id, encryption: 'none', flow: 'xtls-rprx-vision'
        }],
        ['trojan://fixture@node.example:443', 'trojan', { password: 'fixture' }],
        ['ss://aes-128-gcm:fixture@node.example:443', 'shadowsocks', {
            method: 'aes-128-gcm', password: 'fixture', level: 1
        }],
        ['socks5://fixture:pass@node.example:443', 'socks', { user: 'fixture', pass: 'pass' }],
        [`socks://${socksAuth}@node.example:443`, 'socks', { user: 'fixture', pass: 'pass' }],
        ['node.example:443:fixture:pass', 'socks', { user: 'fixture', pass: 'pass' }],
        ['node.example:443', 'socks', {}],
        ['https://fixture:pass@node.example:443', 'http', { user: 'fixture', pass: 'pass' }]
    ];

    for (const [url, protocol, fields] of cases) {
        const expected = { address: 'node.example', port: 443, ...fields };
        const testOutbound = parseProxyLink(url, 'proxy_test');
        assert.equal(testOutbound.protocol, protocol);
        assert.deepEqual(testOutbound.settings, expected);

        const config = generateXrayConfig(url, 10800, { preProxies: [{ url }] });
        const pre = config.outbounds.find(outbound => outbound.tag === 'proxy_pre');
        const main = config.outbounds.find(outbound => outbound.tag === 'proxy_main');
        assert.deepEqual(pre.settings, expected);
        assert.deepEqual(main.settings, expected);
        assert.equal(main.streamSettings.sockopt.dialerProxy, 'proxy_pre');
    }
});
