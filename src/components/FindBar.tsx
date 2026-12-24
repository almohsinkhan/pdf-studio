import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp, X } from "lucide-react";

interface FindBarProps {
  matchCount: number;
  activeMatchNumber: number;
  error: string | null;
  onSearch: (query: string, caseSensitive: boolean) => void;
  onPrevious: () => void;
  onNext: () => void;
  onClose: () => void;
}

export function FindBar({
  matchCount,
  activeMatchNumber,
  error,
  onSearch,
  onPrevious,
  onNext,
  onClose,
}: FindBarProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(
      () => onSearch(query, caseSensitive),
      150
    );
    return () => window.clearTimeout(timer);
  }, [query, caseSensitive, onSearch]);

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [onClose]);

  return (
    <div className="find-bar" role="search" aria-label="Find in PDF">
      <input
        ref={inputRef}
        className="find-bar-input"
        type="text"
        value={query}
        aria-label="Find text in PDF"
        placeholder="Find in PDF"
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            if (event.shiftKey) onPrevious();
            else onNext();
          }
        }}
      />
      <span className="find-bar-counter" aria-live="polite">
        {activeMatchNumber} / {matchCount}
      </span>
      <button
        type="button"
        className={`find-bar-case ${caseSensitive ? "active" : ""}`}
        title="Match case"
        aria-label="Match case"
        aria-pressed={caseSensitive}
        onClick={() => setCaseSensitive((value) => !value)}
      >
        Aa
      </button>
      <button
        type="button"
        className="find-bar-nav"
        title="Previous match (Shift+Enter)"
        aria-label="Previous match"
        disabled={matchCount === 0}
        onClick={onPrevious}
      >
        <ChevronUp size={16} />
      </button>
      <button
        type="button"
        className="find-bar-nav"
        title="Next match (Enter)"
        aria-label="Next match"
        disabled={matchCount === 0}
        onClick={onNext}
      >
        <ChevronDown size={16} />
      </button>
      <button
        type="button"
        className="find-bar-close"
        title="Close find (Esc)"
        aria-label="Close find"
        onClick={onClose}
      >
        <X size={16} />
      </button>
      {error && <div className="find-bar-error" role="alert">{error}</div>}
    </div>
  );
}
