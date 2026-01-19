const express = require('express');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const { PassThrough } = require('stream');

const app = express();
app.use(express.json());
app.use(express.static('public'));

// --- DETECCIÓN DE SISTEMA OPERATIVO ---
// Si es Windows, usa los .exe locales. Si es Linux (Render), usa los comandos globales.
const isWindows = process.platform === "win32";

function getCmd(tool) {
    if (tool === 'ffmpeg') return isWindows ? './ffmpeg.exe' : 'ffmpeg';
    if (tool === 'yt-dlp') return isWindows ? './yt-dlp.exe' : 'yt-dlp';
    return tool;
}

// --- MEMORIA ---
let playlist = [];
let currentTrack = { title: "Radio System - Standby", thumb: "", isStandby: true };
let globalStream = new PassThrough();
globalStream.setMaxListeners(0);

// PROCESOS GLOBALES
let masterBroadcaster = null;
let inputDecoder = null;
let ytDlpProcess = null;
let isSkipping = false;
let lastDataTime = Date.now();
let songStartTime = 0;

// --- UTILS ---
function getMetadata(url) {
    return new Promise((resolve) => {
        const process = spawn(getCmd('yt-dlp'), ['--dump-single-json', '--no-warnings', '--flat-playlist', url]);
        let data = '';
        process.stdout.on('data', c => data += c);
        process.on('close', (code) => {
            if (code === 0 && data) {
                try {
                    const info = JSON.parse(data);
                    resolve({ originalUrl: url, title: info.title || "Audio Live", thumb: info.thumbnail || "" });
                } catch (e) { resolve(null); }
            } else { resolve(null); }
        });
    });
}

function scanUrl(url) {
    return new Promise((resolve) => {
        const process = spawn(getCmd('yt-dlp'), [
            '--dump-single-json', '--no-warnings', '--flat-playlist', '--playlist-end', '50',
            '--ignore-errors', url
        ]);
        let data = '';
        process.stdout.on('data', c => data += c);
        process.on('close', (code) => {
            if (code === 0 && data) {
                try {
                    const info = JSON.parse(data);
                    if (info._type === 'playlist' || (info.entries && info.entries.length > 0)) {
                        return resolve({
                            type: 'playlist',
                            title: info.title || "Playlist",
                            tracks: info.entries.map(e => ({
                                title: e.title, originalUrl: e.url || e.webpage_url || url, thumb: e.thumbnail || ""
                            })).filter(t => t.title)
                        });
                    }
                    return resolve({ type: 'track', track: { originalUrl: url, title: info.title, thumb: info.thumbnail } });
                } catch (e) { resolve(null); }
            } else { resolve(null); }
        });
    });
}

// --- TRANSMISOR MAESTRO (RELOJ CENTRAL) ---
function startMasterBroadcaster() {
    if (masterBroadcaster) { try { masterBroadcaster.kill('SIGKILL'); } catch (e) { } }

    console.log(`[RADIO] 📡 Motor de Audio Iniciado (${isWindows ? 'Modo Windows' : 'Modo Cloud'})`);

    masterBroadcaster = spawn(getCmd('ffmpeg'), [
        '-re',                  // FRENO: Velocidad real 1x
        '-f', 's16le', '-ar', '44100', '-ac', '2', '-i', 'pipe:0',
        '-c:a', 'libmp3lame', '-b:a', '128k',
        '-bufsize', '2048k',    // Buffer estable
        '-f', 'mp3', 'pipe:1'
    ]);

    masterBroadcaster.stdout.pipe(globalStream, { end: false });

    // Manejo de errores silencioso
    masterBroadcaster.stdin.on('error', () => { });
    masterBroadcaster.stdout.on('error', () => { });
    masterBroadcaster.stderr.on('data', () => { });

    masterBroadcaster.on('exit', (code) => {
        console.log(`[SISTEMA] Motor detenido (Código ${code}). Reiniciando...`);
        setTimeout(startMasterBroadcaster, 2000);
    });
}

// --- KEEP ALIVE ---
setInterval(() => {
    if (Date.now() - lastDataTime > 500) {
        if (masterBroadcaster && masterBroadcaster.stdin.writable) {
            try { masterBroadcaster.stdin.write(Buffer.alloc(1024, 0)); } catch (e) { }
        }
    }
}, 250);

function wakeUpRadio() {
    if (currentTrack.isStandby) {
        console.log("[SISTEMA] ⏰ Despertando radio...");
        isSkipping = true;
        if (inputDecoder) {
            inputDecoder.stdout.unpipe();
            try { inputDecoder.kill('SIGKILL'); } catch (e) { }
        }
        setTimeout(playNextSong, 100);
    }
}

// --- DJ MIXER ---
async function playNextSong() {
    // 1. Limpieza
    if (ytDlpProcess) { try { ytDlpProcess.kill('SIGKILL'); } catch (e) { } ytDlpProcess = null; }
    if (inputDecoder) {
        inputDecoder.stdout.unpipe(); // Desconectar del maestro
        try { inputDecoder.kill('SIGKILL'); } catch (e) { }
        inputDecoder = null;
    }
    if (global.gc) global.gc();

    let sourceUrl = null;
    let mode = 'synthetic';

    if (playlist.length > 0) {
        currentTrack = { ...playlist.shift(), isStandby: false };
        sourceUrl = currentTrack.originalUrl;
        mode = 'web';
    } else {
        currentTrack = { title: "Modo Espera (En vivo)", thumb: "", isStandby: true };
        mode = 'synthetic';
    }

    console.log(`[LIVE] ▶️ Cargando: ${currentTrack.title}`);
    songStartTime = Date.now();

    if (mode === 'web') {
        // Usa getCmd para ser compatible
        ytDlpProcess = spawn(getCmd('yt-dlp'), ['--no-warnings', '--force-ipv4', '-f', 'bestaudio', '-o', '-', sourceUrl]);

        inputDecoder = spawn(getCmd('ffmpeg'), [
            '-i', 'pipe:0',
            '-af', 'aresample=44100',
            '-f', 's16le', '-ar', '44100', '-ac', '2', 'pipe:1'
        ]);

        ytDlpProcess.stdout.pipe(inputDecoder.stdin);

        // TUBERÍA INTELIGENTE: Se frena si el maestro va lleno
        inputDecoder.stdout.pipe(masterBroadcaster.stdin, { end: false });

        ytDlpProcess.stderr.on('data', d => {
            if (d.toString().includes('ERROR')) console.error(`[YT-ERR] ${d}`);
        });

    } else {
        // Estática suave
        inputDecoder = spawn(getCmd('ffmpeg'), [
            '-re',
            '-f', 'lavfi',
            '-i', 'anoisesrc=color=brown:amplitude=0.01',
            '-f', 's16le', '-ar', '44100', '-ac', '2', 'pipe:1'
        ]);
        inputDecoder.stdout.pipe(masterBroadcaster.stdin, { end: false });
    }

    inputDecoder.stdout.on('data', () => { lastDataTime = Date.now(); });
    inputDecoder.stdout.on('error', () => { });
    inputDecoder.stdin.on('error', () => { });

    inputDecoder.on('exit', (code) => {
        const duration = (Date.now() - songStartTime) / 1000;

        if (duration < 3 && !isSkipping && mode === 'web') {
            console.log(`[ALERTA] Fallo rápido (${duration}s). Reintentando...`);
            setTimeout(playNextSong, 2000);
        } else if (!isSkipping) {
            playNextSong();
        }
    });

    isSkipping = false;
}

// --- RUTAS ---
app.get('/radio', (req, res) => {
    res.setHeader('Content-Type', 'audio/mpeg');
    globalStream.pipe(res);
    req.on('close', () => globalStream.unpipe(res));
});

app.post('/add', async (req, res) => {
    const info = await getMetadata(req.body.url);
    if (info) {
        playlist.push(info);
        res.json({ status: 'ok' });
        wakeUpRadio();
    } else res.status(500).send("Error");
});

app.post('/scan', async (req, res) => {
    const result = await scanUrl(req.body.url);
    if (result) res.json({ status: 'ok', data: result });
    else res.status(500).json({ error: "Error escaneando" });
});

app.post('/add-bulk', (req, res) => {
    const tracks = req.body.tracks;
    if (tracks && Array.isArray(tracks)) {
        playlist.push(...tracks);
        res.json({ status: 'ok', count: tracks.length });
        wakeUpRadio();
    } else res.status(400).json({ error: "Formato inválido" });
});

app.post('/skip', (req, res) => {
    isSkipping = true;
    console.log("[DJ] Saltando pista...");
    if (inputDecoder) inputDecoder.stdout.unpipe();

    if (inputDecoder) try { inputDecoder.kill('SIGKILL'); } catch (e) { }
    if (ytDlpProcess) try { ytDlpProcess.kill('SIGKILL'); } catch (e) { }

    setTimeout(playNextSong, 200);
    res.json({ status: 'ok' });
});

app.get('/status', (req, res) => res.json({ current: currentTrack, queue: playlist }));
app.get('/current-name', (req, res) => res.json({ title: currentTrack.title }));

process.on('uncaughtException', (err) => console.error('[CRITICAL]', err.message));

// --- ARRANQUE COMPATIBLE CON NUBE ---
const PORT = process.env.PORT || 5000; // Render asigna puerto, Local usa 5000
app.listen(PORT, () => {
    console.log("-----------------------------------------");
    console.log(` RADIO SYSTEM - PUERTO ${PORT} - ${isWindows ? 'WIN32' : 'LINUX'}`);
    console.log("-----------------------------------------");
    startMasterBroadcaster();
    playNextSong();
});