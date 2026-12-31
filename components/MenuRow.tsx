import Icon, { type IconName } from "./Icon.tsx";

interface MenuRowProps {
  icon: IconName;
  label: string;
  value: string;
  disabled: boolean;
  onOpen: () => void;
}

/** A row that opens a page of the panel, like the ones in YouTube's settings menu. */
export default function MenuRow({ icon, label, value, disabled, onOpen }: MenuRowProps) {
  return (
    <button
      type="button"
      className="row"
      aria-disabled={disabled}
      onClick={() => {
        if (!disabled) onOpen();
      }}
    >
      <Icon name={icon} size={24} />
      {label}
      <span className="row-value">{value}</span>
      <Icon name="next" size={24} />
    </button>
  );
}
