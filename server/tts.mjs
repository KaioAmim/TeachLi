// Voz humanizada da leitura em voz alta (Cartesia, vozes nativas pt-BR).
// Sem CARTESIA_API_KEY o servidor responde 503 e o cliente usa a voz do navegador.
const CARTESIA_URL = 'https://api.cartesia.ai/tts/bytes';
const CARTESIA_VERSION = '2025-04-16';
// Vozes nativas pt-BR da biblioteca pública da Cartesia, pelo id usado no TeachLi.
export const TTS_VOICES = {
  lorena: 'a5b0fceb-cc32-4eef-8929-421f55d32e16',
  helena: '8a6d0b8e-8cd8-4952-a41e-b7af18662135',
  isabella: 'c9611be8-aae9-4a93-bb1c-98dd6b7d52a4',
  felipe: '616c64d7-f541-436b-9b8d-e79cfbe19ef9',
  rafael: '07b6f895-78b9-4921-8e10-8a21c99c2e8a',
  heitor: 'b0f46533-d4bb-493f-a26f-a99e1f2e86e3',
};
export const DEFAULT_TTS_VOICE = 'lorena';
export const MAX_TTS_CHARS = 2000;

export class TtsError extends Error {
  constructor(message, status = 502) { super(message); this.status = status; }
}

export function ttsConfigured(env) { return !!env.CARTESIA_API_KEY; }

export async function synthesizeSpeech(text, voice, env, { fetchImpl = fetch } = {}) {
  if (!env.CARTESIA_API_KEY) throw new TtsError('Voz humanizada não configurada.', 503);
  if (typeof text !== 'string' || !text.trim() || text.length > MAX_TTS_CHARS) throw new TtsError('Texto inválido para leitura.', 400);
  const voiceId = TTS_VOICES[Object.hasOwn(TTS_VOICES, voice) ? voice : DEFAULT_TTS_VOICE];
  let response;
  try {
    response = await fetchImpl(CARTESIA_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.CARTESIA_API_KEY}`, 'Cartesia-Version': CARTESIA_VERSION, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model_id: env.CARTESIA_MODEL || 'sonic-3',
        transcript: text.trim(),
        voice: { mode: 'id', id: voiceId },
        language: 'pt',
        output_format: { container: 'mp3', sample_rate: 44100, bit_rate: 128000 },
      }),
      signal: AbortSignal.timeout(Number(env.CARTESIA_TIMEOUT_SECONDS || 15) * 1000),
    });
  } catch {
    throw new TtsError('O serviço de voz não respondeu.', 504);
  }
  if (!response.ok) throw new TtsError(response.status === 429 || response.status === 402 ? 'Limite do serviço de voz atingido.' : 'O serviço de voz recusou a leitura.', response.status === 429 || response.status === 402 ? 429 : 502);
  return Buffer.from(await response.arrayBuffer());
}
