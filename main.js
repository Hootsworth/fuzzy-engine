const { app, BrowserWindow, shell } = require('electron');
const { startServer } = require('./server.js');

let mainWindow = null;
let serverHandle = null;
let serverPort = null;
let isShuttingDown = false;

function createWindow(port, sessionToken) {
    mainWindow = new BrowserWindow({
        width: 1280,
        height: 850,
        minWidth: 1000,
        minHeight: 700,
        title: 'Pixels - Local Node',
        webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true
        },
        backgroundColor: '#faf9f6',
        titleBarStyle: 'default'
    });

    const serverUrl = `http://127.0.0.1:${port}/#token=${encodeURIComponent(sessionToken)}`;
    console.log(`[Electron] Loading UI URL: http://127.0.0.1:${port}`);
    mainWindow.loadURL(serverUrl);

    mainWindow.webContents.setWindowOpenHandler(({ url }) => {
        try {
            const parsed = new URL(url);
            if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
                const isOwnOrigin = (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost')
                    && Number(parsed.port) === port;
                if (!isOwnOrigin) {
                    shell.openExternal(url);
                }
            }
        } catch {
            // Reject malformed URLs
        }
        return { action: 'deny' };
    });

    mainWindow.on('closed', () => {
        mainWindow = null;
    });
}

app.whenReady().then(() => {
    console.log('[Electron] Starting Pixels P2P server...');

    startServer(3000, (err, port, handle) => {
        if (err) {
            console.error('[Electron] Failed to start backend server:', err);
            app.quit();
            return;
        }

        serverHandle = handle;
        serverPort = port;
        console.log(`[Electron] Backend server listening on port ${port}`);
        createWindow(port, handle.sessionToken);
    });
});

app.on('before-quit', async (event) => {
    if (serverHandle && !isShuttingDown) {
        event.preventDefault();
        isShuttingDown = true;
        try {
            await serverHandle.close();
        } catch (err) {
            console.error('[Electron] Error shutting down server:', err);
        } finally {
            serverHandle = null;
            app.quit();
        }
    }
});

app.on('window-all-closed', () => {
    app.quit();
});

app.on('activate', () => {
    if (mainWindow === null && app.isReady() && serverHandle && serverPort) {
        createWindow(serverPort, serverHandle.sessionToken);
    }
});
