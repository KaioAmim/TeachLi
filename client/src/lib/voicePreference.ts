import { useSyncExternalStore } from 'react';
import { fetchSpeech, fetchSpeechStatus } from '@/lib/classroomApi';
import { loadMicrosoftSession } from '@/lib/microsoftAuth';

// Preferência de voz do aluno: vale para a sessão do navegador (aba) e acompanha cada mensagem,
// para que o dispositivo do professor leia a mensagem na voz escolhida.
// As vozes humanizadas são geradas pelo servidor (Cartesia, pt-BR nativas); sem o serviço,
// a leitura cai para a voz do navegador do mesmo gênero.
export type VoiceGender = 'feminina' | 'masculina';
export const STUDENT_VOICE_OPTIONS = [
  { id: 'lorena', label: 'Lorena', gender: 'feminina' },
  { id: 'helena', label: 'Helena', gender: 'feminina' },
  { id: 'isabella', label: 'Isabella', gender: 'feminina' },
  { id: 'felipe', label: 'Felipe', gender: 'masculina' },
  { id: 'rafael', label: 'Rafael', gender: 'masculina' },
  { id: 'heitor', label: 'Heitor', gender: 'masculina' },
] as const satisfies readonly { id: string; label: string; gender: VoiceGender }[];
export type StudentVoice = typeof STUDENT_VOICE_OPTIONS[number]['id'];
export const DEFAULT_STUDENT_VOICE: StudentVoice = 'lorena';
const storageKey = 'teachli.voice';

export const isStudentVoice = (value: unknown): value is StudentVoice =>
  STUDENT_VOICE_OPTIONS.some(option => option.id === value);
export const voiceOption = (voice: StudentVoice) => STUDENT_VOICE_OPTIONS.find(option => option.id === voice)!;

export function readVoicePreference(): StudentVoice {
  try {
    const saved = sessionStorage.getItem(storageKey);
    return isStudentVoice(saved) ? saved : DEFAULT_STUDENT_VOICE;
  } catch {
    return DEFAULT_STUDENT_VOICE;
  }
}

export function saveVoicePreference(voice: StudentVoice) {
  try { sessionStorage.setItem(storageKey, voice); } catch { /* Mantém a escolha só em memória se o armazenamento falhar. */ }
}

// --- Voz do navegador (reserva) ---
// Os navegadores não informam o gênero da voz; os nomes abaixo cobrem as vozes pt-BR/pt-PT
// mais comuns no Windows, macOS, Android/Chrome e Edge.
const FEMALE = /female|feminin|mulher|francisca|maria|luciana|vit[oó]ria|thalita|brenda|giovanna|leila|yara|manuela|fernanda|raquel|helena|joana|catarina|elza|let[ií]cia|camila|google portugu/i;
const MALE = /\bmale\b|masculin|homem|ant[oô]nio|daniel|felipe|f[aá]bio|donato|j[uú]lio|val[eé]rio|nicolau|humberto|duarte|cristiano|ricardo|macerio|leandro/i;

function browserVoice(gender: VoiceGender): SpeechSynthesisVoice | null {
  const pt = window.speechSynthesis.getVoices().filter(voice => voice.lang.toLowerCase().startsWith('pt'));
  const voices = [...pt.filter(voice => /pt[-_]br/i.test(voice.lang)), ...pt.filter(voice => !/pt[-_]br/i.test(voice.lang))];
  return (gender === 'feminina'
    ? voices.find(voice => FEMALE.test(voice.name) && !MALE.test(voice.name))
    : voices.find(voice => MALE.test(voice.name) && !/female/i.test(voice.name))) ?? null;
}

function speakWithBrowser(text: string, gender: VoiceGender) {
  return new Promise<void>(resolve => {
    if (!('speechSynthesis' in window)) return resolve();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = 'pt-BR';
    const voice = browserVoice(gender);
    if (voice) { utterance.voice = voice; utterance.lang = voice.lang; }
    else utterance.pitch = gender === 'feminina' ? 1.25 : 0.75;
    utterance.onend = () => resolve();
    utterance.onerror = () => resolve();
    window.speechSynthesis.speak(utterance);
  });
}

// --- Situação da voz humanizada (para avisar quando a leitura cai na voz do navegador) ---
export type HumanizedVoiceStatus = 'unknown' | 'available' | 'unavailable';
let humanizedStatus: HumanizedVoiceStatus = 'unknown';
let humanizedUnavailableUntil = 0;
const statusListeners = new Set<() => void>();
function setHumanizedStatus(next: HumanizedVoiceStatus) {
  if (next === humanizedStatus) return;
  humanizedStatus = next;
  for (const listener of statusListeners) listener();
}
const subscribeStatus = (listener: () => void) => { statusListeners.add(listener); return () => { statusListeners.delete(listener); }; };
export const useHumanizedVoiceStatus = () => useSyncExternalStore(subscribeStatus, () => humanizedStatus);

const currentSessionToken = () => (loadMicrosoftSession('aluno') || loadMicrosoftSession('professor'))?.token;

export async function refreshHumanizedVoiceStatus() {
  const token = currentSessionToken();
  if (!token) return;
  try {
    const status = await fetchSpeechStatus(token);
    setHumanizedStatus(status.available ? 'available' : 'unavailable');
    humanizedUnavailableUntil = status.available ? 0 : Date.now() + 60000;
  } catch {
    setHumanizedStatus('unavailable');
  }
}

// --- Fila de reprodução: uma fala por vez, sem sobreposição ---
let generation = 0;
let queue: Promise<void> = Promise.resolve();
let currentAudio: HTMLAudioElement | null = null;

function playBlob(blob: Blob, token: number) {
  return new Promise<void>(resolve => {
    if (token !== generation) return resolve();
    const url = URL.createObjectURL(blob);
    const audio = new Audio(url);
    currentAudio = audio;
    const done = () => { URL.revokeObjectURL(url); if (currentAudio === audio) currentAudio = null; resolve(); };
    audio.onended = done; audio.onerror = done; audio.onpause = done;
    audio.play().catch(done);
  });
}

async function play(text: string, voice: StudentVoice, token: number) {
  if (token !== generation) return;
  const sessionToken = currentSessionToken();
  if (sessionToken && Date.now() > humanizedUnavailableUntil) {
    try {
      const blob = await fetchSpeech(text, voice, sessionToken);
      setHumanizedStatus('available');
      return await playBlob(blob, token);
    } catch {
      // Serviço fora do ar, sem chave ou cota esgotada: evita repetir a tentativa a cada mensagem por 1 minuto.
      humanizedUnavailableUntil = Date.now() + 60000;
      setHumanizedStatus('unavailable');
    }
  }
  if (token === generation) await speakWithBrowser(text, voiceOption(voice).gender);
}

export function stopSpeech() {
  generation++;
  queue = Promise.resolve();
  currentAudio?.pause();
  currentAudio = null;
  if ('speechSynthesis' in window) window.speechSynthesis.cancel();
}

// Fala o texto com a voz escolhida. `interrupt` corta o que estiver tocando; sem ele, entra na fila.
export function speakText(text: string, voice: StudentVoice = DEFAULT_STUDENT_VOICE, { interrupt = true } = {}) {
  if (interrupt) stopSpeech();
  const token = generation;
  queue = queue.then(() => play(text, isStudentVoice(voice) ? voice : DEFAULT_STUDENT_VOICE, token));
  return queue;
}

// Algumas plataformas carregam a lista de vozes do navegador de forma assíncrona.
export function warmUpVoices() {
  if ('speechSynthesis' in window) window.speechSynthesis.getVoices();
}
