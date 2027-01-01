import { useEffect, useState, type FormEvent } from "react";
import { Send, Settings2, Sparkles, X } from "lucide-react";

export type RagMode = "off" | "ollama" | "api";

export interface RagConfig {
  mode: RagMode;
  ollamaUrl: string;
  ollamaModel: string;
  apiBaseUrl: string;
  apiKey: string;
  apiModel: string;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  citations?: number[];
}

const DEFAULT_CONFIG: RagConfig = {
  mode: "ollama",
  ollamaUrl: "http://localhost:11434",
  ollamaModel: "gemma3:4b",
  apiBaseUrl: "https://api.groq.com/openai/v1",
  apiKey: "",
  apiModel: "openai/gpt-oss-120b",
};

interface AskPdfSidebarProps {
  onClose: () => void;
  onJumpToPage: (page: number) => void;
  messages: ChatMessage[];
  onSendMessage: (question: string, config: RagConfig) => void;
  isLoading: boolean;
  pageCount: number;
  scannedPages?: number[];
  onRunOcr: () => void;
  ocrProgress?: { done: number; total: number } | null;
  ocrError?: string | null;
}

function loadConfig(): RagConfig {
  try {
    const saved = localStorage.getItem("pdf_studio_rag_config");
    if (!saved) return DEFAULT_CONFIG;

    const parsed: unknown = JSON.parse(saved);
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      return DEFAULT_CONFIG;
    }

    const values = parsed as Record<string, unknown>;
    const mode = values.mode;
    if (mode !== "off" && mode !== "ollama" && mode !== "api") {
      return DEFAULT_CONFIG;
    }

    const apiBaseUrl =
      typeof values.apiBaseUrl === "string"
        ? values.apiBaseUrl
        : DEFAULT_CONFIG.apiBaseUrl;
    let apiModel =
      typeof values.apiModel === "string"
        ? values.apiModel
        : DEFAULT_CONFIG.apiModel;
    const isGroqEndpoint =
      apiBaseUrl.trim().replace(/\/+$/, "").toLowerCase() ===
      "https://api.groq.com/openai/v1";
    if (isGroqEndpoint) {
      if (apiModel.trim() === "llama-3.1-8b-instant") {
        apiModel = "openai/gpt-oss-20b";
      } else if (apiModel.trim() === "llama-3.3-70b-versatile") {
        apiModel = "openai/gpt-oss-120b";
      }
    }

    return {
      mode,
      ollamaUrl:
        typeof values.ollamaUrl === "string"
          ? values.ollamaUrl
          : DEFAULT_CONFIG.ollamaUrl,
      ollamaModel:
        typeof values.ollamaModel === "string"
          ? values.ollamaModel
          : DEFAULT_CONFIG.ollamaModel,
      apiBaseUrl,
      apiKey:
        typeof values.apiKey === "string" ? values.apiKey : DEFAULT_CONFIG.apiKey,
      apiModel,
    };
  } catch {
    return DEFAULT_CONFIG;
  }
}

export function AskPdfSidebar({
  onClose,
  onJumpToPage,
  messages,
  onSendMessage,
  isLoading,
  pageCount,
  scannedPages = [],
  onRunOcr,
  ocrProgress = null,
  ocrError = null,
}: AskPdfSidebarProps) {
  const [config, setConfig] = useState<RagConfig>(loadConfig);
  const [showSettings, setShowSettings] = useState(false);
  const [input, setInput] = useState("");

  useEffect(() => {
    localStorage.setItem("pdf_studio_rag_config", JSON.stringify(config));
  }, [config]);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const question = input.trim();
    if (!question || isLoading || config.mode === "off") return;
    onSendMessage(question, config);
    setInput("");
  };

  return (
    <aside className="rag-sidebar" aria-label="Ask PDF">
      <div className="rag-header">
        <div className="rag-title">
          <Sparkles size={14} />
          <span>Ask PDF</span>
        </div>
        <div className="rag-header-actions">
          <button
            className={`icon-btn ${showSettings ? "active" : ""}`}
            title="Model & API settings"
            aria-label="Model and API settings"
            aria-expanded={showSettings}
            onClick={() => setShowSettings((visible) => !visible)}
          >
            <Settings2 size={14} />
          </button>
          <button
            className="icon-btn"
            title="Close sidebar"
            aria-label="Close Ask PDF sidebar"
            onClick={onClose}
          >
            <X size={14} />
          </button>
        </div>
      </div>

      <div className="rag-mode-bar" aria-label="AI mode">
        {(["off", "ollama", "api"] as const).map((mode) => (
          <button
            key={mode}
            type="button"
            className={`rag-mode-btn ${config.mode === mode ? "active" : ""}`}
            aria-pressed={config.mode === mode}
            onClick={() => setConfig((previous) => ({ ...previous, mode }))}
          >
            {mode === "off" ? "Off" : mode === "ollama" ? "Ollama" : "API"}
          </button>
        ))}
      </div>

      {scannedPages.length > 0 && (
        <div className="rag-scanned-notice" role="status">
          <span>
            {scannedPages.length} page
            {scannedPages.length === 1 ? " has" : "s have"} little/no text
            (scanned or image-based).
          </span>
          <button
            type="button"
            className="rag-ocr-btn"
            onClick={onRunOcr}
            disabled={ocrProgress !== null}
          >
            {ocrProgress
              ? `Running OCR (${ocrProgress.done}/${ocrProgress.total})...`
              : "Run OCR"}
          </button>
        </div>
      )}
      {ocrError && (
        <div className="rag-ocr-error" role="alert">
          OCR failed: {ocrError}
        </div>
      )}

      {showSettings && config.mode !== "off" && (
        <div className="rag-settings">
          {config.mode === "ollama" ? (
            <>
              <label htmlFor="rag-ollama-url">Ollama URL</label>
              <input
                id="rag-ollama-url"
                type="url"
                value={config.ollamaUrl}
                onChange={(event) =>
                  setConfig((previous) => ({
                    ...previous,
                    ollamaUrl: event.target.value,
                  }))
                }
                placeholder="http://localhost:11434"
              />
              <label htmlFor="rag-ollama-model">Model</label>
              <input
                id="rag-ollama-model"
                type="text"
                value={config.ollamaModel}
                onChange={(event) =>
                  setConfig((previous) => ({
                    ...previous,
                    ollamaModel: event.target.value,
                  }))
                }
                placeholder="gemma3:4b"
              />
            </>
          ) : (
            <>
              <label htmlFor="rag-api-url">API Base URL (OpenAI-compatible)</label>
              <input
                id="rag-api-url"
                type="url"
                value={config.apiBaseUrl}
                onChange={(event) =>
                  setConfig((previous) => ({
                    ...previous,
                    apiBaseUrl: event.target.value,
                  }))
                }
                placeholder="https://api.groq.com/openai/v1"
              />
              <label htmlFor="rag-api-key">API Key</label>
              <input
                id="rag-api-key"
                type="password"
                value={config.apiKey}
                onChange={(event) =>
                  setConfig((previous) => ({
                    ...previous,
                    apiKey: event.target.value,
                  }))
                }
                placeholder="API key"
                autoComplete="off"
              />
              <p className="rag-settings-note">Stored locally on this device.</p>
              <label htmlFor="rag-api-model">Model</label>
              <input
                id="rag-api-model"
                type="text"
                value={config.apiModel}
                onChange={(event) =>
                  setConfig((previous) => ({
                    ...previous,
                    apiModel: event.target.value,
                  }))
                }
                placeholder="llama-3.3-70b-versatile"
              />
            </>
          )}
        </div>
      )}

      <div className="rag-messages" aria-live="polite">
        {config.mode === "off" ? (
          <div className="rag-empty">
            AI is turned off. Switch to <strong>Ollama</strong> (local) or{" "}
            <strong>API</strong> above to ask questions about this document.
          </div>
        ) : messages.length === 0 ? (
          <div className="rag-empty">
            Ready to answer questions across {pageCount} page
            {pageCount === 1 ? "" : "s"}.
          </div>
        ) : (
          messages.map((message) => (
            <div key={message.id} className={`rag-msg ${message.role}`}>
              <div className="rag-msg-content">{message.content}</div>
              {message.citations && message.citations.length > 0 && (
                <div className="rag-citations" aria-label="Citations">
                  {message.citations.map((page) => (
                    <button
                      key={page}
                      type="button"
                      className="rag-citation-chip"
                      onClick={() => onJumpToPage(page)}
                    >
                      p. {page}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))
        )}
        {isLoading && (
          <div className="rag-msg assistant loading" role="status">
            Thinking…
          </div>
        )}
      </div>

      <form className="rag-input-row" onSubmit={handleSubmit}>
        <input
          type="text"
          className="rag-input"
          aria-label="Question about this PDF"
          placeholder={
            config.mode === "off"
              ? "Enable Ollama or API to ask…"
              : "Ask anything about this PDF…"
          }
          value={input}
          onChange={(event) => setInput(event.target.value)}
          disabled={config.mode === "off" || isLoading}
        />
        <button
          type="submit"
          className="rag-send-btn"
          disabled={config.mode === "off" || isLoading || !input.trim()}
          title="Send"
          aria-label="Send question"
        >
          <Send size={14} />
        </button>
      </form>
    </aside>
  );
}
