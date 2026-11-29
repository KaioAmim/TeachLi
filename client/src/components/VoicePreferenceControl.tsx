import { useEffect, useId, useRef, useState } from "react";
import { Settings, Volume2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useClassroomConnection } from "@/contexts/ClassroomContext";
import { STUDENT_VOICE_OPTIONS, refreshHumanizedVoiceStatus, speakText, useHumanizedVoiceStatus, voiceOption, type VoiceGender } from "@/lib/voicePreference";

const GROUPS: { gender: VoiceGender; label: string }[] = [
  { gender: "feminina", label: "Feminina" },
  { gender: "masculina", label: "Masculina" },
];

// Aviso discreto quando a leitura está usando a voz do dispositivo (serviço fora do ar ou cota do dia esgotada).
export function HumanizedVoiceNotice() {
  const status = useHumanizedVoiceStatus();
  useEffect(() => { void refreshHumanizedVoiceStatus(); }, []);
  if (status !== "unavailable") return null;
  return <p className="voice-fallback-note" role="status">Voz humanizada indisponível no momento; usando a voz do dispositivo.</p>;
}

// Engrenagem com as configurações da sessão do aluno: a voz escolhida acompanha cada
// mensagem enviada e é usada quando o professor ouve a mensagem.
export function VoicePreferenceControl() {
  const { voice, setVoice } = useClassroomConnection();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => { if (!rootRef.current?.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") { setOpen(false); triggerRef.current?.focus(); } };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", close); document.removeEventListener("keydown", escape); };
  }, [open]);

  return (
    <div className="voice-settings" ref={rootRef}>
      <Button ref={triggerRef} type="button" variant="outline" size="icon" aria-label="Configurações de voz"
        aria-expanded={open} aria-controls={panelId} onClick={() => setOpen(value => !value)}>
        <Settings size={18} aria-hidden="true" />
      </Button>
      {open && (
        <div id={panelId} className="voice-settings-panel" role="dialog" aria-label="Configurações de voz">
          <p className="voice-settings-title">Voz das mensagens</p>
          {GROUPS.map(group => (
            <fieldset key={group.gender}>
              <legend>{group.label}</legend>
              <div className="voice-settings-choices">
                {STUDENT_VOICE_OPTIONS.filter(option => option.gender === group.gender).map(option => (
                  <label key={option.id} data-checked={voice === option.id}>
                    <input type="radio" name="student-voice" value={option.id} checked={voice === option.id} onChange={() => setVoice(option.id)} />
                    {option.label}
                  </label>
                ))}
              </div>
            </fieldset>
          ))}
          <HumanizedVoiceNotice />
          <Button type="button" variant="ghost" size="sm"
            onClick={() => speakText(`Olá! Eu sou a voz ${voiceOption(voice).label}.`, voice)}>
            <Volume2 size={16} aria-hidden="true" /> Testar {voiceOption(voice).label}
          </Button>
        </div>
      )}
    </div>
  );
}
