// i18n-es: the one Vite helper the chat uses (types: [] keeps vite/client out). i18n.ts finds the catalogs with it.
interface ImportMeta {
  glob(pattern: string, options: { eager: true; import: "default" }): Record<string, unknown>;
}
