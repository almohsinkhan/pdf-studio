import { useEffect, useRef, useState } from "react";
import { Eye, EyeOff, LockKeyhole } from "lucide-react";

interface PasswordPromptProps {
  filename: string;
  incorrect: boolean;
  onSubmit: (password: string) => void;
  onCancel: () => void;
}

export function PasswordPrompt({
  filename,
  incorrect,
  onSubmit,
  onCancel,
}: PasswordPromptProps) {
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setPassword("");
    inputRef.current?.focus();
  }, [incorrect]);

  return (
    <div className="pdf-password-backdrop">
      <section
        className="pdf-password-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="pdf-password-title"
        aria-describedby="pdf-password-message"
      >
        <div className="pdf-password-heading">
          <LockKeyhole size={19} aria-hidden="true" />
          <div>
            <h2 id="pdf-password-title">Unlock PDF</h2>
            <p title={filename}>{filename}</p>
          </div>
        </div>
        <p
          id="pdf-password-message"
          className={`pdf-password-message ${incorrect ? "error" : ""}`}
          role={incorrect ? "alert" : "status"}
        >
          {incorrect
            ? "Incorrect password. Please try again."
            : "This PDF is password-protected. Enter the password to open it."}
        </p>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            onSubmit(password);
          }}
        >
          <label className="pdf-password-field">
            <span>Password</span>
            <span className="pdf-password-input-wrap">
              <input
                ref={inputRef}
                type={showPassword ? "text" : "password"}
                value={password}
                onChange={(event) => setPassword(event.currentTarget.value)}
                autoComplete="current-password"
                autoFocus
              />
              <button
                type="button"
                className="pdf-password-toggle"
                aria-label={showPassword ? "Hide password" : "Show password"}
                aria-pressed={showPassword}
                onClick={() => setShowPassword((visible) => !visible)}
              >
                {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </span>
          </label>
          <div className="pdf-password-actions">
            <button
              type="button"
              className="tools-secondary-button"
              onClick={onCancel}
            >
              Cancel
            </button>
            <button type="submit" className="tools-primary-button">
              Unlock &amp; Open
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
