import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, AArrowDown, AArrowUp, GraduationCap, MessageSquareText } from "lucide-react";
import { useClassroomConnection, type RoomMessage } from "@/contexts/ClassroomContext";

/** Pausa que encerra um parágrafo: falas mais próximas que isso continuam o mesmo assunto. */
const PARAGRAPH_GAP_MS = 25_000;
/** Limite de tamanho para um parágrafo não virar um bloco difícil de ler. */
const PARAGRAPH_MAX_CHARS = 450;
const FONT_SIZES = ["normal", "grande", "maior"] as const;
type FontSize = (typeof FONT_SIZES)[number];
const FONT_STORAGE_KEY = "teachli:transcript-font";

interface Paragraph { id: string; author: string; startedAt: number; text: string }

/** Junta as frases do professor (enviadas a cada pausa da fala) em parágrafos legíveis. */
function toParagraphs(messages: RoomMessage[]): Paragraph[] {
  const paragraphs: Paragraph[] = [];
  let lastAt = 0;
  for (const message of [...messages].sort((a, b) => a.createdAt - b.createdAt)) {
    if (message.role !== "professor") continue;
    const text = message.text.trim();
    if (!text) continue;
    const previous = paragraphs[paragraphs.length - 1];
    if (previous && previous.author === message.author && message.createdAt - lastAt < PARAGRAPH_GAP_MS && previous.text.length + text.length < PARAGRAPH_MAX_CHARS) {
      previous.text = `${previous.text} ${text}`;
    } else {
      paragraphs.push({ id: message.id, author: message.author, startedAt: message.createdAt, text });
    }
    lastAt = message.createdAt;
  }
  return paragraphs;
}

const formatTime = (timestamp: number) => new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit" }).format(new Date(timestamp));

/** Leitura contínua da fala do professor para o aluno, no lugar da lista de mensagens picadas. */
export function ProfessorTranscript() {
  const { status, error, professor, messages, lessonEndedAt } = useClassroomConnection();
  const paragraphs = useMemo(() => toParagraphs(messages), [messages]);
  const [fontSize, setFontSize] = useState<FontSize>(() => {
    const saved = localStorage.getItem(FONT_STORAGE_KEY) as FontSize | null;
    return saved && FONT_SIZES.includes(saved) ? saved : "normal";
  });
  const [hasUnread, setHasUnread] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const followRef = useRef(true);
  const latestText = paragraphs[paragraphs.length - 1]?.text ?? "";

  const scrollToLatest = (smooth = false) => {
    const element = scrollRef.current;
    if (!element) return;
    element.scrollTo({ top: element.scrollHeight, behavior: smooth ? "smooth" : "auto" });
    followRef.current = true;
    setHasUnread(false);
  };

  // Acompanha a fala enquanto o aluno está no fim; se ele subiu para reler, só avisa que há novidade.
  useEffect(() => {
    if (followRef.current) scrollToLatest();
    else if (latestText) setHasUnread(true);
  }, [paragraphs.length, latestText]);

  useEffect(() => { scrollToLatest(); }, [fontSize]);

  const changeFont = (step: 1 | -1) => {
    const next = FONT_SIZES[Math.min(FONT_SIZES.length - 1, Math.max(0, FONT_SIZES.indexOf(fontSize) + step))];
    setFontSize(next);
    localStorage.setItem(FONT_STORAGE_KEY, next);
  };

  const live = status === "connected" && professor && !lessonEndedAt;
  const state = status !== "connected" ? "Desconectado" : lessonEndedAt ? "Aula finalizada" : professor ? "Ao vivo" : "Aguardando professor";

  return (
    <section className="professor-transcript classroom-panel-embedded" aria-labelledby="professor-transcript-title">
      {error && <p className="room-error" role="alert">{error}</p>}
      <div className="professor-transcript-heading">
        <span className="professor-transcript-icon" aria-hidden="true"><MessageSquareText size={18} /></span>
        <h2 id="professor-transcript-title">Fala do professor</h2>
        <span className="professor-transcript-state" data-live={live} role="status"><i aria-hidden="true" />{state}</span>
        <div className="professor-transcript-font" role="group" aria-label="Tamanho do texto">
          <button type="button" onClick={() => changeFont(-1)} disabled={fontSize === FONT_SIZES[0]} aria-label="Diminuir texto"><AArrowDown size={17} aria-hidden="true" /></button>
          <button type="button" onClick={() => changeFont(1)} disabled={fontSize === FONT_SIZES[FONT_SIZES.length - 1]} aria-label="Aumentar texto"><AArrowUp size={17} aria-hidden="true" /></button>
        </div>
      </div>

      <div className="professor-transcript-body">
        <div
          ref={scrollRef}
          className="professor-transcript-scroll"
          data-size={fontSize}
          role="log"
          aria-label="Fala do professor, em ordem cronológica"
          aria-live="polite"
          aria-relevant="additions text"
          tabIndex={0}
          onScroll={event => {
            const element = event.currentTarget;
            followRef.current = element.scrollHeight - element.scrollTop - element.clientHeight < 48;
            if (followRef.current) setHasUnread(false);
          }}
        >
          {paragraphs.length ? paragraphs.map((paragraph, index) => (
            <p key={paragraph.id} data-latest={index === paragraphs.length - 1}>
              <time dateTime={new Date(paragraph.startedAt).toISOString()}>{formatTime(paragraph.startedAt)}</time>
              <span>{paragraph.text}</span>
            </p>
          )) : (
            <div className="classroom-empty">
              <GraduationCap size={22} aria-hidden="true" />
              <p>{professor ? "Quando o professor falar, o texto aparece aqui." : "O texto aparece aqui quando o professor entrar e começar a falar."}</p>
            </div>
          )}
        </div>
        {hasUnread && (
          <button type="button" className="professor-transcript-jump" onClick={() => scrollToLatest(true)}>
            <ArrowDown size={15} aria-hidden="true" /> Novas falas
          </button>
        )}
      </div>
    </section>
  );
}
