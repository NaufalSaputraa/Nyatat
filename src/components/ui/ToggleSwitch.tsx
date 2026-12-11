export interface ToggleSwitchProps {
  id: string;
  checked: boolean;
  disabled?: boolean;
  ariaDescribedBy?: string;
  onChange: (checked: boolean) => void;
}

export function ToggleSwitch({
  id,
  checked,
  disabled = false,
  ariaDescribedBy,
  onChange,
}: ToggleSwitchProps) {
  return (
    <label
      htmlFor={id}
      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors duration-150 ${
        disabled ? "cursor-not-allowed opacity-55" : "cursor-pointer"
      }`}
      style={{
        borderColor: checked ? "var(--accent)" : "var(--border-strong)",
        backgroundColor: checked ? "var(--accent)" : "var(--bg-canvas)",
      }}
    >
      <input
        id={id}
        type="checkbox"
        checked={checked}
        disabled={disabled}
        aria-describedby={ariaDescribedBy}
        onChange={(e) => onChange(e.target.checked)}
        className="peer sr-only"
      />
      <span
        aria-hidden="true"
        className="pointer-events-none inline-block h-3.5 w-3.5 rounded-full shadow-sm transition-transform duration-150 ease-[var(--ease-spring)] peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--accent)]"
        style={{
          backgroundColor: checked ? "var(--accent-fg)" : "var(--text-secondary)",
          transform: checked ? "translateX(17px)" : "translateX(2px)",
        }}
      />
    </label>
  );
}
