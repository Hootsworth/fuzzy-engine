const { createAppServer } = require('./src/server/httpServer');
const { DEFAULT_HTTP_PORT, getLocalNetworkInfo } = require('./src/server/config');

function getLocalIp() {
    return getLocalNetworkInfo().ip;
}

function startServer(startPort = DEFAULT_HTTP_PORT, callback, options = {}) {
    createAppServer({ startPort, ...options })
        .then((handle) => {
            console.log('=======================================================');
            console.log('Pixels Mesh Node running locally!');
            console.log(`UI interface: http://127.0.0.1:${handle.port}`);
            console.log(`Local Network IP: ${handle.localIp}`);
            console.log('=======================================================');
            if (typeof callback === 'function') {
                callback(null, handle.port, handle);
            }
        })
        .catch((err) => {
            console.error('Failed to start server:', err);
            if (typeof callback === 'function') {
                callback(err);
            }
        });
}

if (require.main === module) {
    const initialPort = Number(process.env.PORT) || DEFAULT_HTTP_PORT;
    startServer(initialPort, (err, _port, handle) => {
        if (err) {
            process.exit(1);
        }

        const shutdown = async () => {
            try {
                await handle.close();
            } finally {
                process.exit(0);
            }
        };

        process.once('SIGINT', shutdown);
        process.once('SIGTERM', shutdown);
    });
} else {
    module.exports = {
        startServer,
        createAppServer,
        getLocalIp
    };
}
