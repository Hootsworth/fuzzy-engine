const dgram = require('dgram');
const { UDP_PORT, isValidIpv4, sanitizeLanName } = require('./config');

function createDiscoveryService({ getLocalInfo, onLansChanged }) {
    const discoveredLans = new Map();
    let udpSocket = null;
    let broadcastInterval = null;
    let sweepInterval = null;
    let activeUdpPort = UDP_PORT;
    let isHosting = false;
    let hostedLanName = '';
    let started = false;

    function getDiscoveredLans() {
        return Array.from(discoveredLans.values()).map((lan) => ({
            name: lan.name,
            ip: lan.ip,
            port: lan.port
        }));
    }

    function getHostingState() {
        return {
            isHosting,
            hostedLanName
        };
    }

    function notifyLansChanged() {
        if (typeof onLansChanged === 'function') {
            onLansChanged(getDiscoveredLans());
        }
    }

    function start(udpPort = UDP_PORT) {
        if (started) return;
        started = true;
        activeUdpPort = udpPort;

        try {
            udpSocket = dgram.createSocket({ type: 'udp4', reuseAddr: true });

            udpSocket.on('error', (err) => {
                console.warn('[UDP Discovery] Socket error:', err.message);
                try {
                    udpSocket?.close();
                } catch {
                    // Ignore close errors
                }
                udpSocket = null;
            });

            udpSocket.on('message', (msg, rinfo) => {
                try {
                    const data = JSON.parse(msg.toString('utf8'));
                    if (!data || data.type !== 'pixels-lan') return;

                    const cleanName = sanitizeLanName(data.name);
                    if (!cleanName) return;

                    const port = Number(data.port);
                    if (!Number.isInteger(port) || port < 1 || port > 65535) return;

                    const remoteIp = isValidIpv4(rinfo?.address)
                        ? rinfo.address
                        : (isValidIpv4(data.ip) ? data.ip : '');
                    if (!remoteIp) return;

                    const local = getLocalInfo();
                    if (remoteIp === local.ip && port === local.port) {
                        return;
                    }

                    const key = `${remoteIp}:${port}`;
                    const existing = discoveredLans.get(key);
                    const changed = !existing || existing.name !== cleanName;

                    discoveredLans.set(key, {
                        name: cleanName,
                        ip: remoteIp,
                        port,
                        lastSeen: Date.now()
                    });

                    if (changed) {
                        notifyLansChanged();
                    }
                } catch {
                    // Ignore malformed UDP packets
                }
            });

            udpSocket.on('listening', () => {
                try {
                    udpSocket.setBroadcast(true);
                } catch (err) {
                    console.warn('[UDP Discovery] Could not enable broadcast:', err.message);
                }
            });

            udpSocket.bind(activeUdpPort);

            sweepInterval = setInterval(() => {
                const now = Date.now();
                let changed = false;
                for (const [key, lan] of discoveredLans.entries()) {
                    if (now - lan.lastSeen > 6000) {
                        discoveredLans.delete(key);
                        changed = true;
                    }
                }
                if (changed) {
                    notifyLansChanged();
                }
            }, 2000);
        } catch (err) {
            console.warn('[UDP Discovery] Failed to start:', err.message);
        }
    }

    function sendBroadcastPacket() {
        if (!udpSocket || !isHosting) return;
        const local = getLocalInfo();
        const payload = Buffer.from(JSON.stringify({
            type: 'pixels-lan',
            name: hostedLanName,
            ip: local.ip,
            port: local.port
        }), 'utf8');

        const targets = new Set([local.broadcastAddress || '255.255.255.255', '255.255.255.255']);
        for (const target of targets) {
            try {
                udpSocket.send(payload, 0, payload.length, activeUdpPort, target);
            } catch {
                // Suppress transient interface errors
            }
        }
    }

    function startHosting(lanName) {
        const cleanName = sanitizeLanName(lanName);
        if (!cleanName) return false;

        if (isHosting) {
            stopHosting();
        }

        isHosting = true;
        hostedLanName = cleanName;
        sendBroadcastPacket();
        broadcastInterval = setInterval(sendBroadcastPacket, 2000);
        return true;
    }

    function stopHosting() {
        if (!isHosting && !broadcastInterval) return;
        isHosting = false;
        hostedLanName = '';
        if (broadcastInterval) {
            clearInterval(broadcastInterval);
            broadcastInterval = null;
        }
    }

    function stop() {
        stopHosting();
        if (sweepInterval) {
            clearInterval(sweepInterval);
            sweepInterval = null;
        }
        if (udpSocket) {
            try {
                udpSocket.close();
            } catch {
                // Ignore already-closed errors
            }
            udpSocket = null;
        }
        started = false;
    }

    return {
        start,
        startHosting,
        stopHosting,
        stop,
        getDiscoveredLans,
        getHostingState
    };
}

module.exports = {
    createDiscoveryService
};
