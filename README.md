# PDF Studio

PDF Studio is a local-first desktop PDF reader with optional AI-powered document Q&A. It is built with Tauri v2, React, and TypeScript.

## Features

- Read PDFs with page navigation, zoom, and page thumbnails.
- Find text across a PDF with keyboard navigation and highlighted matches.
- Switch between continuous and single-page views, use two-page spreads, and enable PDF-only night mode.
- Highlight selected text or add notes from the PDF's right-click context menu.
- Edit PDFs from Tools with draggable text and image annotations, formatting, cropping, and flattened export.
- Switch between Read and Tools workspaces. Tools can merge, split, rotate, and remove PDF pages; add watermarks and page numbers; convert PDFs and images; and open the Rearrange Pages workspace.
- Use the toolbar menu to print, save a copy, open the containing folder, view document properties, and see keyboard shortcuts.
- Ask questions about an open PDF using local Ollama or an OpenAI-compatible API.
- Retrieve document context with a TypeScript BM25 search pipeline; no vector database or embedding model is required.
- Detect pages with little or no embedded text and optionally run OCR.
- Jump to cited pages from AI answers.

## Installation

Download a package for your platform from the [GitHub Releases](https://github.com/almohsinkhan/pdf-studio/releases) page. On Linux, available bundle formats may include RPM, Debian, and AppImage.

Examples (replace the filenames with the package you downloaded):

```bash
# Fedora / RHEL
sudo dnf install ./<package-name>.rpm

# Ubuntu / Debian
sudo apt install ./<package-name>.deb

# AppImage
chmod +x ./<package-name>.AppImage
./<package-name>.AppImage
```

## Development

### Requirements

- Node.js and npm
- Rust and Cargo
- The [Tauri v2 prerequisites](https://v2.tauri.app/start/prerequisites/) for your operating system
- Tesseract OCR, if you want to run OCR on scanned pages
- Ollama, if you want to use a local LLM for Q&A

### Run locally

```bash
npm install
npm run tauri dev
```

### Build

```bash
# Type-check and build the frontend
npm run build

# Build desktop application bundles for this platform
npm run tauri build
```

## Using Ask PDF

Open a PDF and select **Ask PDF** to open the Q&A sidebar. Choose a mode:

- **Off:** Disables AI requests.
- **Ollama:** Sends questions and PDF text to the configured Ollama endpoint (default: `http://localhost:11434`). Choose a model available in your Ollama installation.
- **API:** Sends questions and PDF text to the configured OpenAI-compatible API. Enter its base URL, API key, and model in the sidebar settings.

The app extracts and searches PDF text locally. In API mode, document text is sent to the configured provider as context; short documents may be sent in full. The API key and AI settings are saved in the app's local storage. Use Off mode to avoid AI requests, or Ollama with a local endpoint to keep requests on your machine.

For scanned or image-based pages, choose **Run OCR** in the sidebar. OCR requires Tesseract to be installed and available on the system `PATH`.

The toolbar menu also provides continuous/single-page and dual-page viewing, odd-page placement, PDF-only night mode, printing, Save As, and document properties. View preferences are saved in local storage. Use **F11** to toggle fullscreen.

Use **Ctrl+F** (or **Cmd+F** on macOS) or the magnifying-glass toolbar button to find text. Press **Enter** and **Shift+Enter** to move between matches.

## How it works

PDF text extraction, chunking, BM25 ranking, context selection, and citation validation are implemented in [`src/utils/pdfRag.ts`](src/utils/pdfRag.ts). Text is extracted page by page. Pages with fewer than 50 extracted characters are flagged as likely scanned or image-based.

For longer documents, the app ranks text chunks against the question and includes the most relevant chunks as context. Short documents (up to 24,000 extracted characters) use all extracted text as context. Follow-up questions can incorporate the preceding user question during retrieval. A relevance check can decline a question before making an AI request when matching document content is insufficient.

AI answers can cite pages using references such as `[Page 12]` or `p. 12`. The app only creates page-jump buttons for valid page numbers present in the context used for that answer.

### AI endpoints

Ollama requests use `/api/chat`. API mode uses the OpenAI-compatible `/chat/completions` endpoint. For API mode, enter the provider's base URL in settings; the app appends `/chat/completions`.

| Provider | Base URL |
| --- | --- |
| Groq | `https://api.groq.com/openai/v1` |
| DeepSeek | `https://api.deepseek.com` |
| OpenRouter | `https://openrouter.ai/api/v1` |

Select a model supported by the chosen provider.

## Project details

The Tauri desktop shell uses the operating system's native webview. PDF processing and retrieval run in the TypeScript frontend, avoiding a separate Python service, vector database, or embedding-model download. This keeps the application lightweight; installed package sizes vary by platform and release format.

OCR is performed by the system Tesseract executable through the Tauri backend. It is optional and is not bundled as an OCR model.
