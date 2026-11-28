const os = require('os');

const UDP_PORT = 41234;
const DEFAULT_HTTP_PORT = 3000;
const DEFAULT_MESH_TTL = 8;

const LOOPBACK_ADDRESSES = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const ALLOWED_OLLAMA_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const VIRTUAL_IFACE_PATTERN = /^(lo|utun|tun|tap|docker|veth|br-|vmnet|vboxnet|tailscale|wg)/i;

function isLoopbackAddress(addr) {
    if (typeof addr !== 'string') return false;
    return LOOPBACK_ADDRESSES.has(addr.trim());
}

function isValidIpv4(ip) {
    if (typeof ip !== 'string') return false;
    const parts = ip.trim().split('.');
    if (parts.length !== 4) return false;
    for (const part of parts) {
        if (!/^\d{1,3}$/.test(part)) return false;
        const num = Number(part);
        if (num < 0 || num > 255) return false;
        if (part.length > 1 && part.startsWith('0')) return false;
    }
    return true;
}

function sanitizeLanName(name) {
    if (typeof name !== 'string') return '';
    return name
        .replace(/[\u0000-\u001F\u007F]/g, '')
        .trim()
        .slice(0, 64);
}

function validateOllamaHost(rawHost) {
    const candidate = (typeof rawHost === 'string' && rawHost.trim())
        ? rawHost.trim()
        : 'http://localhost:11434';

    let parsed;
    try {
        parsed = new URL(candidate);
    } catch {
        throw new Error('Invalid Ollama URL format.');
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('Ollama host must use http or https.');
    }

    const hostname = parsed.hostname.toLowerCase();
    if (!ALLOWED_OLLAMA_HOSTS.has(hostname)) {
        throw new Error('Ollama proxy only permits loopback hosts (localhost, 127.0.0.1, ::1).');
    }

    return parsed.origin;
}

function ipv4ToInt(ip) {
    const parts = ip.split('.').map(Number);
    return (((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3]) >>> 0;
}

function intToIpv4(num) {
    return [
        (num >>> 24) & 255,
        (num >>> 16) & 255,
        (num >>> 8) & 255,
        num & 255
    ].join('.');
}

function computeBroadcastAddress(ip, netmask) {
    if (!isValidIpv4(ip) || !isValidIpv4(netmask)) {
        return '255.255.255.255';
    }
    const ipInt = ipv4ToInt(ip);
    const maskInt = ipv4ToInt(netmask);
    const bcastInt = (ipInt | (~maskInt >>> 0)) >>> 0;
    return intToIpv4(bcastInt);
}

function isRfc1918(ip) {
    if (ip.startsWith('192.168.') || ip.startsWith('10.')) return true;
    if (ip.startsWith('172.')) {
        const second = Number(ip.split('.')[1]);
        return second >= 16 && second <= 31;
    }
    return false;
}

function getLocalNetworkInfo() {
    const interfaces = os.networkInterfaces();
    const candidates = [];

    for (const [name, addrs] of Object.entries(interfaces)) {
        if (!Array.isArray(addrs)) continue;
        for (const iface of addrs) {
            if (iface.family !== 'IPv4' || iface.internal) continue;
            if (iface.address.startsWith('169.254.')) continue;

            let score = 0;
            if (!VIRTUAL_IFACE_PATTERN.test(name)) score += 10;
            if (isRfc1918(iface.address)) score += 5;

            candidates.push({
                name,
                ip: iface.address,
                netmask: iface.netmask || '255.255.255.0',
                broadcastAddress: computeBroadcastAddress(iface.address, iface.netmask || '255.255.255.0'),
                score
            });
        }
    }

    candidates.sort((a, b) => b.score - a.score);
    if (candidates.length > 0) {
        const best = candidates[0];
        return {
            ip: best.ip,
            netmask: best.netmask,
            broadcastAddress: best.broadcastAddress
        };
    }

    return {
        ip: '127.0.0.1',
        netmask: '255.0.0.0',
        broadcastAddress: '255.255.255.255'
    };
}

module.exports = {
    UDP_PORT,
    DEFAULT_HTTP_PORT,
    DEFAULT_MESH_TTL,
    isLoopbackAddress,
    isValidIpv4,
    sanitizeLanName,
    validateOllamaHost,
    computeBroadcastAddress,
    getLocalNetworkInfo
};
