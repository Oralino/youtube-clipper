import { useEffect, useRef, type KeyboardEvent } from "react";
import Icon from "./Icon.tsx";

interface OptionListProps<Value> {
  label: string;
  options: { value: Value; label: string }[];
  selected: Value;
  onSelect: (value: Value) => void;
}

/** One-of-many choices (quality, upscale). Arrow keys move between them, Enter or Space picks. */
export default function OptionList<Value extends string | number | null>({
  label,
  options,
  selected,
  onSelect,
}: OptionListProps<Value>) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
  }, []);

  function handleKeyDown(event: KeyboardEvent) {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const rows = [...(list.current?.querySelectorAll<HTMLElement>('[role="radio"]') ?? [])];
    const index = rows.indexOf(event.target as HTMLElement);
    rows[(index + step + rows.length) % rows.length]?.focus();
  }

  return (
    <div
      ref={list}
      className="options"
      role="radiogroup"
      aria-label={label}
      onKeyDown={handleKeyDown}
    >
      {options.map((option) => (
        <button
          key={String(option.value)}
          type="button"
          className="row"
          role="radio"
          aria-checked={option.value === selected}
          tabIndex={option.value === selected ? 0 : -1}
          onClick={() => onSelect(option.value)}
        >
          <span className="row-check">
            {option.value === selected && <Icon name="check" size={24} />}
          </span>
          {option.label}
        </button>
      ))}
    </div>
  );
}
