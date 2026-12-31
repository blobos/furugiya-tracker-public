/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Backend origin override (default: http://127.0.0.1:8080 in dev, same-origin in a build). */
  readonly VITE_API_BASE?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}