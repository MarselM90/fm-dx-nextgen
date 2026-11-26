'use strict';

/**
 * FM-DX NextGen — Entry Point (beta1 / Step 5c)
 */

const path = require('path');
const pkg = require('./package.json');
const { createLogger } = require('./src/core/logger');
const platform = require('./src/core/platform');
const { createConfigStore } = require('./src/config/config-store');
const { createAuthManager } = require('./src/security/auth');
const { createTxLocalStore } = require('./src/fm/tx-local');
const { createLogoLocalService } = require('./src/fm/logo-local');
const { createNowPlayingLocal } = require('./src/fm/now-playing-local');
const { createSpectrumStore } = require('./src/fm/spectrum-store');
const { createAudioPipeline } = require('./src/audio/audio-pipeline');
const { createDabController } = require('./src/dab/dab-controller');
const { createTimeLimitManager } = require('./src/features/time-limit');
const { createTefDriver } = require('./src/fm/tef-driver');
const { createHttpServer } = require('./src/web/http-server');
const { createWsHub } = require('./src/web/ws-hub');

const BASE_DIR = __dirname;
const PUBLIC_DIR = path.join(BASE_DIR, 'public');

const logger = createLogger({ maxLines: 400 });
const configStore = createConfigStore(BASE_DIR, logger);
const authManager = createAuthManager({ configStore, logger });
const txLocal = createTxLocalStore({ configStore, logger });
const logoLocal = createLogoLocalService(PUBLIC_DIR);
const spectrumStore = createSpectrumStore({ configStore, logger });
const timeLimit = createTimeLimitManager({ configStore, logger });

let tefDriver = null;
const nowPlayingLocal = createNowPlayingLocal({
    configStore,
    logoService: logoLocal,
    onUpdate: (np) => {
        if (tefDriver) tefDriver.setNowPlaying(np);
    }
});

tefDriver = createTefDriver({
    configStore,
    txLocal,
    logoLocal,
    nowPlayingLocal,
    spectrumStore,
    logger
});

const audioPipeline = createAudioPipeline({
    baseDir: BASE_DIR,
    configStore,
    getTunerMeta: () => (tefDriver ? tefDriver.getState() : {}),
    logger
});

const dabController = createDabController({
    baseDir: BASE_DIR,
    configStore,
    logger
});

const envPort = parseInt(process.env.NEXTGEN_PORT || '', 10);
const cfg = configStore.get();
const startupPort = (!cfg.setupCompleted && Number.isFinite(envPort) && envPort >= 1024 && envPort <= 65535)
    ? envPort
    : cfg.server.port;

let wsHub = null;

const httpApp = createHttpServer({
    baseDir: BASE_DIR,
    version: pkg.version,
    configStore,
    authManager,
    tefDriver,
    txLocal,
    logoLocal,
    nowPlayingLocal,
    spectrumStore,
    audioPipeline,
    dabController,
    timeLimit,
    getWsClientCount: () => (wsHub ? wsHub.getClientCount() : 0),
    getConnectedClients: () => (wsHub ? wsHub.getConnectedClients() : []),
    disconnectClientsByIp: (ip) => (wsHub ? wsHub.disconnectClientsByIp(ip) : 0),
    onConfigChanged: () => {
        if (wsHub) wsHub.broadcast({ type: 'config_updated' });
    },
    onSetupCompleted: () => {
        tefDriver.start();
        audioPipeline.reconfigure();
        dabController.start().catch(() => {});
    },
    onTimeLimitChanged: () => {
        if (wsHub) wsHub.broadcastTimeLimitUpdates();
    },
    logger
});

wsHub = createWsHub({
    server: httpApp.server,
    getPort: () => httpApp.getPort(),
    configStore,
    authManager,
    tefDriver,
    spectrumStore,
    audioPipeline,
    dabController,
    timeLimit,
    logger
});

async function start() {
    try {
        const bound = await httpApp.listen(startupPort, cfg.server.bindHost || '0.0.0.0');
        const lanIps = platform.getLocalLanAddresses();
        const ff = platform.resolveFfmpegBinary(BASE_DIR);
        const abraca = platform.resolveAbracaBinary(BASE_DIR, cfg.dab && cfg.dab.binaryPath);

        logger.info(`FM-DX NextGen v${pkg.version} started on ${platform.PLATFORM}/${platform.ARCH} (Node ${process.version})`);
        logger.info(`Mode: ${cfg.server.lanOnly ? 'LAN-ONLY (restricted)' : 'Public / All interfaces'} | Port: ${bound.port} | ffmpeg: ${ff.path ? ff.source : 'missing'} | AbracaDABra: ${abraca.path ? abraca.source : 'missing'}`);
        logger.info(`Local URL: http://localhost:${bound.port}/`);
        for (const ip of lanIps) {
            logger.info(`LAN URL:   http://${ip}:${bound.port}/`);
        }

        if (!cfg.setupCompleted) {
            const pin = authManager.getSetupPin();
            logger.localBanner('');
            logger.localBanner('================================================================');
            logger.localBanner('  FIRST-RUN SETUP REQUIRED — FM-DX NextGen');
            logger.localBanner(`  Open in browser: http://localhost:${bound.port}/`);
            if (lanIps.length > 0) {
                logger.localBanner(`  Or from LAN:     http://${lanIps[0]}:${bound.port}/`);
            }
            logger.localBanner(`  SETUP PIN:       ${pin}`);
            logger.localBanner('  (Enter this PIN in the browser to unlock hardware scan & save)');
            logger.localBanner('================================================================');
            logger.localBanner('');
        } else {
            tefDriver.start();
            audioPipeline.warmUpIfNeeded();
            dabController.start().catch(() => {});
        }
    } catch (err) {
        logger.error(`Cannot start HTTP server on port ${startupPort}: ${err.message}`);
        process.exit(1);
    }
}

let shuttingDown = false;
async function shutdown(sig) {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info(`Received ${sig}, shutting down cleanly...`);
    try { await dabController.stop(); } catch (e) {}
    try { await audioPipeline.stop(); } catch (e) {}
    try { tefDriver.stop(); } catch (e) {}
    try { if (wsHub) await wsHub.close(); } catch (e) {}
    try { await httpApp.close(); } catch (e) {}
    process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

start();
