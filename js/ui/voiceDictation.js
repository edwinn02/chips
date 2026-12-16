import { state } from '../state.js';
import { parseVoiceTranscript, createVoiceDeduplicator } from '../voice.js';
import {
  findLocalRunnerByBib,
  quickRegisterArrival,
  captureBlankTimestamp
} from './llegadas.js';
import { showToast } from './toast.js';
import { playFeedback } from './sound.js';

const VOICE_ONLY_KNOWN_KEY = 'chip_voice_only_known_v1';
const VOICE_TTS_KEY = 'chip_voice_tts_v1';

const SpeechRecognitionApi =
  typeof window !== 'undefined'
    ? (window.SpeechRecognition || window.webkitSpeechRecognition || null)
    : null;

const deduper = createVoiceDeduplicator(4000);

let recognition = null;
let isListening = false;
let restartTimer = null;
let consecutiveErrors = 0;
let wakeLockSentinel = null;
let onUpdateCallback = null;
let onlyKnownBibs = false;
let ttsEnabled = false;
let lastRegisteredText = '';

function loadVoicePrefs() {
  try {
    onlyKnownBibs = localStorage.getItem(VOICE_ONLY_KNOWN_KEY) === 'true';
    ttsEnabled = localStorage.getItem(VOICE_TTS_KEY) === 'true';
  } catch (_) {}
}

function saveVoicePrefs() {
  try {
    localStorage.setItem(VOICE_ONLY_KNOWN_KEY, String(onlyKnownBibs));
    localStorage.setItem(VOICE_TTS_KEY, String(ttsEnabled));
  } catch (_) {}
}

async function acquireVoiceWakeLock() {
  if (typeof navigator === 'undefined' || !navigator.wakeLock) return;
  try {
    if (!wakeLockSentinel) {
      wakeLockSentinel = await navigator.wakeLock.request('screen');
      wakeLockSentinel.addEventListener('release', () => {
        wakeLockSentinel = null;
      });
    }
  } catch (_) {}
}

function releaseVoiceWakeLock() {
  if (!wakeLockSentinel) return;
  try {
    wakeLockSentinel.release();
  } catch (_) {}
  wakeLockSentinel = null;
}

function speakShortConfirmation(text) {
  if (!ttsEnabled || !state.soundEnabled) return;
  if (typeof window === 'undefined' || !window.speechSynthesis) return;
  try {
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(String(text));
    utter.lang = 'es-PA';
    utter.rate = 1.18;
    utter.volume = 0.9;
    window.speechSynthesis.speak(utter);
  } catch (_) {}
}

function setTranscriptUI(text, isInterim = false) {
  const el = document.getElementById('voice-transcript');
  if (!el) return;
  el.textContent = text;
  el.classList.toggle('interim', !!isInterim);
}

function updateVoicePanelUI() {
  const btn = document.getElementById('btn-voice-toggle');
  const box = document.getElementById('voice-status-box');
  const dot = document.getElementById('voice-live-dot');
  const stateLbl = document.getElementById('voice-state-label');
  const lastEl = document.getElementById('voice-last-badge');
  const onlyChk = document.getElementById('chk-voice-only-known');
  const ttsChk = document.getElementById('chk-voice-tts');

  if (onlyChk) onlyChk.checked = onlyKnownBibs;
  if (ttsChk) ttsChk.checked = ttsEnabled;

  if (btn) {
    btn.classList.toggle('btn-accent', isListening);
    btn.classList.toggle('voice-active', isListening);
    const labelSpan = btn.querySelector('.voice-btn-label');
    if (labelSpan) {
      labelSpan.textContent = isListening ? 'Detener dictado' : 'Dictado por voz';
    }
  }

  if (box) {
    box.classList.toggle('listening', isListening);
  }
  if (dot) {
    dot.classList.toggle('live', isListening);
  }
  if (stateLbl) {
    if (!SpeechRecognitionApi) {
      stateLbl.textContent = 'No disponible en este navegador (usa Chrome, Edge o Safari)';
    } else {
      stateLbl.textContent = isListening
        ? 'Escuchando en vivo · dicta dorsales en voz alta'
        : 'Dictado manos libres inactivo';
    }
  }
  if (lastEl) {
    if (lastRegisteredText) {
      lastEl.textContent = lastRegisteredText;
      lastEl.style.display = 'inline-flex';
    } else {
      lastEl.style.display = 'none';
    }
  }
}

function processFinalTranscript(transcript) {
  const { bibs, command } = parseVoiceTranscript(transcript);

  if (command === 'stop') {
    stopVoiceDictation(false);
    showToast('Dictado por voz detenido por comando');
    return;
  }

  if (command === 'capture') {
    captureBlankTimestamp({ onAfterUpdate: onUpdateCallback });
    lastRegisteredText = 'Tiempo capturado sin dorsal';
    setTranscriptUI(`"${transcript}" → Tiempo capturado sin dorsal`, false);
    speakShortConfirmation('Tiempo');
    updateVoicePanelUI();
    return;
  }

  if (!bibs.length) {
    setTranscriptUI(`Escuchado: "${transcript}" (sin dorsal detectado)`, false);
    return;
  }

  const registeredList = [];
  const ignoredUnknown = [];
  const ignoredDup = [];

  for (const spokenBib of bibs) {
    const matched = findLocalRunnerByBib(spokenBib);

    if (onlyKnownBibs && state.runners.length > 0 && !matched) {
      ignoredUnknown.push(spokenBib);
      continue;
    }

    const canonicalBib = matched ? matched.bib : spokenBib;
    if (!deduper.shouldAccept(canonicalBib)) {
      ignoredDup.push(canonicalBib);
      continue;
    }

    const res = quickRegisterArrival({
      bibOverride: canonicalBib,
      skipFocus: true,
      onAfterUpdate: onUpdateCallback
    });

    if (res && res.ok) {
      registeredList.push(res);
    }
  }

  if (registeredList.length) {
    const last = registeredList[registeredList.length - 1];
    const lapSuffix = last.lapNumber ? ` · V${last.lapNumber}` : '';
    const nameSuffix = last.runnerName ? ` · ${last.runnerName}` : '';
    lastRegisteredText = `Último: #${last.bib}${lapSuffix} (${last.time})`;
    setTranscriptUI(
      `Registrado: ${registeredList.map(r => '#' + r.bib).join(', ')}${nameSuffix}`,
      false
    );
    speakShortConfirmation(registeredList.map(r => r.bib).join(', '));
  } else if (ignoredUnknown.length) {
    playFeedback('error');
    setTranscriptUI(
      `Ignorado (no está en base): ${ignoredUnknown.map(b => '#' + b).join(', ')}`,
      false
    );
  } else if (ignoredDup.length) {
    setTranscriptUI(
      `Repetido (<4s), omitido: ${ignoredDup.map(b => '#' + b).join(', ')}`,
      false
    );
  }

  updateVoicePanelUI();
}

function startRecognitionSession() {
  if (!SpeechRecognitionApi || !isListening) return;

  try {
    recognition = new SpeechRecognitionApi();
    recognition.lang = 'es-PA';
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;

    recognition.onstart = () => {
      consecutiveErrors = 0;
      updateVoicePanelUI();
    };

    recognition.onresult = event => {
      let interimText = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const res = event.results[i];
        const text = (res[0] && res[0].transcript ? res[0].transcript : '').trim();
        if (!text) continue;
        if (res.isFinal) {
          processFinalTranscript(text);
        } else {
          interimText += (interimText ? ' ' : '') + text;
        }
      }
      if (interimText) {
        setTranscriptUI(`Oyendo: "${interimText}…"`, true);
      }
    };

    recognition.onerror = event => {
      const err = event && event.error ? event.error : 'unknown';
      if (err === 'not-allowed' || err === 'service-not-allowed') {
        isListening = false;
        releaseVoiceWakeLock();
        updateVoicePanelUI();
        setTranscriptUI('Permiso de micrófono denegado. Habilítalo en el navegador para usar dictado.', false);
        showToast('Habilita el permiso del micrófono en tu navegador para dictar dorsales', true);
        return;
      }
      if (err === 'audio-capture') {
        isListening = false;
        releaseVoiceWakeLock();
        updateVoicePanelUI();
        setTranscriptUI('No se detectó ningún micrófono disponible.', false);
        showToast('No se encontró micrófono en este dispositivo', true);
        return;
      }
      if (err !== 'no-speech' && err !== 'aborted') {
        consecutiveErrors++;
      }
    };

    recognition.onend = () => {
      recognition = null;
      if (!isListening) {
        updateVoicePanelUI();
        return;
      }
      if (consecutiveErrors >= 5) {
        isListening = false;
        releaseVoiceWakeLock();
        updateVoicePanelUI();
        showToast('El dictado por voz se detuvo por error de red/micrófono. Toca de nuevo para reanudar.', true);
        return;
      }
      clearTimeout(restartTimer);
      restartTimer = setTimeout(() => {
        if (isListening) startRecognitionSession();
      }, 200);
    };

    recognition.start();
  } catch (err) {
    isListening = false;
    releaseVoiceWakeLock();
    updateVoicePanelUI();
    showToast('No se pudo iniciar el dictado por voz: ' + err.message, true);
  }
}

export function isVoiceDictationActive() {
  return isListening;
}

export function startVoiceDictation() {
  if (!SpeechRecognitionApi) {
    showToast('Tu navegador no soporta dictado por voz. Usa Chrome, Edge o Safari.', true);
    updateVoicePanelUI();
    return;
  }
  if (isListening) return;

  isListening = true;
  consecutiveErrors = 0;
  deduper.reset();
  acquireVoiceWakeLock();
  playFeedback('start');
  setTranscriptUI('Escuchando… di números de dorsal (ej. "104", "218") o "tiempo".', true);
  updateVoicePanelUI();
  startRecognitionSession();
}

export function stopVoiceDictation(silent = false) {
  clearTimeout(restartTimer);
  const wasActive = isListening;
  isListening = false;
  releaseVoiceWakeLock();
  if (recognition) {
    try {
      recognition.onend = null;
      recognition.stop();
    } catch (_) {}
    recognition = null;
  }
  updateVoicePanelUI();
  if (wasActive && !silent) {
    setTranscriptUI('Dictado detenido. Toca "Dictado por voz" para reanudar.', false);
  }
}

export function toggleVoiceDictation() {
  if (isListening) {
    stopVoiceDictation(false);
    showToast('Dictado por voz desactivado');
  } else {
    startVoiceDictation();
  }
}

export function initVoiceDictation({ onAfterUpdate } = {}) {
  onUpdateCallback = onAfterUpdate || null;
  loadVoicePrefs();

  const btn = document.getElementById('btn-voice-toggle');
  const onlyChk = document.getElementById('chk-voice-only-known');
  const ttsChk = document.getElementById('chk-voice-tts');

  if (btn) {
    btn.addEventListener('click', () => toggleVoiceDictation());
  }
  if (onlyChk) {
    onlyChk.checked = onlyKnownBibs;
    onlyChk.addEventListener('change', e => {
      onlyKnownBibs = !!e.target.checked;
      saveVoicePrefs();
    });
  }
  if (ttsChk) {
    ttsChk.checked = ttsEnabled;
    ttsChk.addEventListener('change', e => {
      ttsEnabled = !!e.target.checked;
      saveVoicePrefs();
    });
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && isListening) {
      acquireVoiceWakeLock();
    }
  });

  updateVoicePanelUI();
}
