import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { LucideIcon } from "lucide-react";

export interface LessonTool {
  id: string;
  label: string;
  icon: LucideIcon;
  /** Número exibido ao lado do nome (ex.: quantidade de materiais). Oculto quando 0 ou ausente. */
  badge?: number;
  /** Indicador de atividade em andamento (ex.: gravação), visível mesmo com a aba fechada. */
  live?: boolean;
  content: ReactNode;
}

const STORAGE_KEY = "teachli:lesson-tool";

/**
 * Menu de ferramentas da aula em abas. Para adicionar uma ferramenta nova, basta incluir um item
 * em `tools`. Todos os painéis ficam montados e só os inativos são escondidos: assim uma gravação
 * ou um envio em andamento não é interrompido quando o professor troca de aba.
 */
export function LessonToolTabs({ tools, label = "Ferramentas da aula" }: { tools: LessonTool[]; label?: string }) {
  const [active, setActive] = useState(() => {
    const saved = sessionStorage.getItem(STORAGE_KEY);
    return tools.some(tool => tool.id === saved) ? saved! : tools[0]?.id;
  });
  const tabRefs = useRef(new Map<string, HTMLButtonElement>());

  const select = (id: string, focus = false) => {
    setActive(id);
    sessionStorage.setItem(STORAGE_KEY, id);
    if (focus) tabRefs.current.get(id)?.focus();
  };

  // Padrão ARIA de abas: setas, Home e End movem entre as abas.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = tools.findIndex(tool => tool.id === active);
    const target = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: tools.length - 1 }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    select(tools[(target + tools.length) % tools.length].id, true);
  };

  return (
    <section className="lesson-tools" aria-label={label}>
      <div className="lesson-tools-tabs" role="tablist" aria-label={label} onKeyDown={onKeyDown}>
        {tools.map(({ id, label: name, icon: Icon, badge, live }) => (
          <button
            key={id}
            ref={element => { if (element) tabRefs.current.set(id, element); else tabRefs.current.delete(id); }}
            type="button"
            role="tab"
            id={`lesson-tool-tab-${id}`}
            aria-controls={`lesson-tool-panel-${id}`}
            aria-selected={active === id}
            tabIndex={active === id ? 0 : -1}
            onClick={() => select(id)}
          >
            <Icon size={16} aria-hidden="true" />
            <span>{name}</span>
            {!!badge && <span className="lesson-tools-badge" aria-label={`${badge} ${badge === 1 ? "item" : "itens"}`}>{badge}</span>}
            {live && <span className="lesson-tools-live" aria-label="em andamento" />}
          </button>
        ))}
      </div>
      {tools.map(({ id, content }) => (
        <div key={id} id={`lesson-tool-panel-${id}`} role="tabpanel" aria-labelledby={`lesson-tool-tab-${id}`} className="lesson-tools-panel" hidden={active !== id} tabIndex={0}>
          {content}
        </div>
      ))}
    </section>
  );
}
