import { useId, useRef, type ButtonHTMLAttributes, type ReactNode } from "react";

export function Button({ tone = "plain", icon, children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & {
  tone?: "plain" | "primary" | "danger" | "quiet";
  icon?: ReactNode;
}) {
  return (
    <button type="button" className={`button ${tone}`} {...rest}>
      {icon}
      {children && <span>{children}</span>}
    </button>
  );
}

export function IconButton({ label, children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button type="button" className="icon-button" aria-label={label} title={label} {...rest}>
      {children}
    </button>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children(id)}
      {hint && <p className="hint">{hint}</p>}
    </div>
  );
}

export function NumberField({ label, value, placeholder, onCommit }: {
  label: string; value: number | null; placeholder?: string; onCommit: (n: number | null) => void;
}) {
  return (
    <Field label={label}>
      {(id) => (
        <input
          id={id} type="number" min={0} max={999} step="any" defaultValue={value ?? ""} placeholder={placeholder}
          onBlur={(e) => {
            const n = e.target.value === "" ? null : Math.max(0, Math.min(999, Number(e.target.value)));
            if (n !== value) onCommit(n);
          }}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        />
      )}
    </Field>
  );
}

export function Slider({ label, value, min, max, step = 1, format, onChange }: {
  label: string; value: number; min: number; max: number; step?: number;
  format: (v: number) => string; onChange: (v: number) => void;
}) {
  const id = useId();
  return (
    <div className="slider">
      <label htmlFor={id}>{label}</label>
      <output htmlFor={id}>{format(value)}</output>
      <input id={id} type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
    </div>
  );
}

/** Marca lo que no sale de un dato. */
export function Assumption({ children }: { children: string }) {
  return <p className="assumption"><b>Supuesto</b> {children}</p>;
}

export function Segmented<T extends string>({ label, value, options, onChange }: {
  label: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void;
}) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={o.value === value} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Switch({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="switch">
      <input type="checkbox" role="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span className="track" aria-hidden />
      <span>
        {label}
        {hint && <small>{hint}</small>}
      </span>
    </label>
  );
}

export function FileButton({ accept, multiple, onFiles, children, icon }: {
  accept: string; multiple?: boolean; onFiles: (files: File[]) => void; children: ReactNode; icon?: ReactNode;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <Button icon={icon} onClick={() => input.current!.click()}>{children}</Button>
      <input
        ref={input} type="file" accept={accept} multiple={multiple} hidden
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = "";
          if (files.length) onFiles(files);
        }}
      />
    </>
  );
}
