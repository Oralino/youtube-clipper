import { useId } from "react";
import { formatTime } from "../lib/time.ts";
import Icon from "./Icon.tsx";

interface TimeFieldProps {
  label: string;
  value: string;
  /** Which error text describes this field, if it's wrong. */
  errorId: string | null;
  useCurrentName: string;
  /** Read-only while a clip is being saved. */
  locked?: boolean;
  onChange: (value: string) => void;
  onBlur: () => void;
  onUseCurrent: () => void;
}

export default function TimeField({
  label,
  value,
  errorId,
  useCurrentName,
  locked = false,
  onChange,
  onBlur,
  onUseCurrent,
}: TimeFieldProps) {
  const id = useId();

  return (
    <div className="time-field">
      <label className="visually-hidden" htmlFor={id}>
        {label}
      </label>
      <input
        id={id}
        className="time-input"
        type="text"
        inputMode="numeric"
        autoComplete="off"
        spellCheck={false}
        placeholder={formatTime(0)}
        value={value}
        readOnly={locked}
        aria-invalid={errorId !== null}
        aria-describedby={errorId ?? undefined}
        onChange={(event) => onChange(event.target.value)}
        onBlur={onBlur}
      />
      <button
        type="button"
        className="icon-button"
        aria-label={useCurrentName}
        title={useCurrentName}
        aria-disabled={locked}
        onClick={() => {
          if (!locked) onUseCurrent();
        }}
      >
        <Icon name="now" />
      </button>
    </div>
  );
}
