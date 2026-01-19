const express = require('express');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const { PassThrough } = require('stream');

const app = express();
app.use(express.json());
app.use(express.static('public'));

// --- DETECCIÓN DE SISTEMA ---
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

let masterBroadcaster = null;
let inputDecoder = null;
let ytDlpProcess = null;
let isSkipping = false;
let lastDataTime = Date.now();

// --- MOTOR DE AUDIO MAESTRO ---
function startMasterBroadcaster() {
    if (masterBroadcaster) { try { masterBroadcaster.kill('SIGKILL'); } catch(e){} }

    console.log("[AUDIO] 📡 Iniciando Motor Maestro...");
    
    masterBroadcaster = spawn(getCmd('ffmpeg'), [
        '-re',                  
        '-f', 's16le', '-ar', '44100', '-ac', '2', '-i', 'pipe:0',
        '-c:a', 'libmp3lame', '-b:a', '128k', 
        '-af', 'highpass=f=30,lowpass=f=15000', // Limpieza básica de ruido
        '-f', 'mp3', 'pipe:1'
    ]);

    masterBroadcaster.stdout.pipe(globalStream, { end: false });

    // Capturar errores del motor
    masterBroadcaster.stderr.on('data', (d) => {
        const msg = d.toString();
        if (msg.includes('Error')) console.error(`[FFMPEG-MASTER] ${msg}`);
    });

    masterBroadcaster.on('exit', () => setTimeout(startMasterBroadcaster, 2000));
}

// --- KEEP ALIVE (Silencio de seguridad) ---
setInterval(() => {
    if (Date.now() - lastDataTime > 500) {
        if (masterBroadcaster && masterBroadcaster.stdin.writable) {
            try { masterBroadcaster.stdin.write(Buffer.alloc(2048, 0)); } catch (e) {}
        }
    }
}, 300);

// --- DJ MIXER ---
async function playNextSong() {
    // Limpieza total antes de empezar
    if (ytDlpProcess) { try { ytDlpProcess.kill('SIGKILL'); } catch(e){} ytDlpProcess = null; }
    if (inputDecoder) { try { inputDecoder.kill('SIGKILL'); } catch(e){} inputDecoder = null; }

    let mode = 'synthetic';
    if (playlist.length > 0) {
        currentTrack = { ...playlist.shift(), isStandby: false };
        mode = 'web';
    } else {
        currentTrack = { title: "Modo Espera (Señal Activa)", thumb: "", isStandby: true };
        mode = 'synthetic';
    }

    console.log(`\n[DJ] >>> REPRODUCIENDO: ${currentTrack.title} [${mode.toUpperCase()}]`);
    const startTime = Date.now();

    if (mode === 'web') {
        // 1. Descargador con reintentos y headers de navegador real
        ytDlpProcess = spawn(getCmd('yt-dlp'), [
            '--no-warnings', 
            '--user-agent', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
            '-f', 'bestaudio', 
            '-o', '-', 
            currentTrack.originalUrl
        ]);
        
        // 2. Decodificador con buffer de entrada
        inputDecoder = spawn(getCmd('ffmpeg'), [
            '-i', 'pipe:0', 
            '-af', 'aresample=44100', 
            '-f', 's16le', '-ar', '44100', '-ac', '2', 'pipe:1'
        ]);
        
        ytDlpProcess.stdout.pipe(inputDecoder.stdin);
        inputDecoder.stdout.pipe(masterBroadcaster.stdin, { end: false });

        // Logs de error de YouTube
        ytDlpProcess.stderr.on('data', d => console.log(`[YT-DL] ${d.toString().trim()}`));
        inputDecoder.stderr.on('data', d => {
            const msg = d.toString();
            if (msg.includes('error')) console.log(`[DECODER] ${msg.trim()}`);
        });

    } else {
        // Estática
        inputDecoder = spawn(getCmd('ffmpeg'), [
            '-re', '-f', 'lavfi', '-i', 'anoisesrc=color=brown:amplitude=0.01', 
            '-f', 's16le', '-ar', '44100', '-ac', '2', 'pipe:1'
        ]);
        inputDecoder.stdout.pipe(masterBroadcaster.stdin, { end: false });
    }

    inputDecoder.stdout.on('data', () => { lastDataTime = Date.now(); });

    inputDecoder.on('exit', (code) => {
        const duration = (Date.now() - startTime) / 1000;
        console.log(`[DJ] Pista finalizada. Duración: ${duration}s (Código: ${code})`);

        if (!isSkipping) {
            // Si la canción duró menos de 5 segundos, algo falló
            const delay = duration < 5 ? 5000 : 500;
            if (duration < 5) console.log("[SISTEMA] ⚠️ Fallo detectado. Esperando 5s para reintentar...");
            setTimeout(playNextSong, delay);
        }
    });

    isSkipping = false;
}

// --- API ---
app.get('/radio', (req, res) => {
    res.setHeader('Content-Type', 'audio/mpeg');
    globalStream.pipe(res);
    req.on('close', () => globalStream.unpipe(res));
});

app.post('/add-bulk', (req, res) => {
    if (req.body.tracks) {
        playlist.push(...req.body.tracks);
        if (currentTrack.isStandby) {
            isSkipping = true;
            if (inputDecoder) try { inputDecoder.kill('SIGKILL'); } catch(e){}
            setTimeout(playNextSong, 200);
        }
        res.json({status: 'ok'});
    }
});

app.post('/skip', (req, res) => {
    isSkipping = true;
    if (inputDecoder) inputDecoder.stdout.unpipe();
    if (inputDecoder) try { inputDecoder.kill('SIGKILL'); } catch(e){}
    if (ytDlpProcess) try { ytDlpProcess.kill('SIGKILL'); } catch(e){}
    setTimeout(playNextSong, 500);
    res.json({status: 'ok'});
});

app.get('/status', (req, res) => res.json({ current: currentTrack, queue: playlist }));

// Rutas adicionales (/scan, etc) se mantienen igual...

const PORT = process.env.PORT || 5000;
app.listen(PORT, () => {
    console.log(`\n--- RADIO SYSTEM ONLINE [PUERTO ${PORT}] ---`);
    startMasterBroadcaster();
    playNextSong();
});
