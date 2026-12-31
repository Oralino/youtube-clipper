import type { ReactNode } from "react";
import { STRINGS } from "../lib/strings.ts";
import Icon from "./Icon.tsx";

interface MenuPageProps {
  title: string;
  note: string;
  onBack: () => void;
  children: ReactNode;
}

/** A page opened from a MenuRow; ClipPanel shows it in place of the main one. */
export default function MenuPage({ title, note, onBack, children }: MenuPageProps) {
  return (
    <div className="page">
      <div className="header menu-header">
        <button
          type="button"
          className="icon-button"
          aria-label={STRINGS.panel.back}
          onClick={onBack}
        >
          <Icon name="back" size={24} />
        </button>
        <h2 id="clip-panel-heading" className="title">
          {title}
        </h2>
      </div>
      <div className="scroll">
        {children}
        <p className="note menu-note">{note}</p>
      </div>
    </div>
  );
}
