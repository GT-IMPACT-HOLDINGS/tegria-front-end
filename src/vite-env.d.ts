/// <reference types="vite/client" />

declare const __TEGRIA_DEPLOYED_AT__: string;

interface ImportMetaEnv {
  readonly DEPLOY_TARGET?: string;
  readonly GTIH_SDK_URL?: string;
  readonly OSNG_STORE_BASE_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
