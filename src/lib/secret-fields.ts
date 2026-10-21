/**
 * Local keys saved in the OS user-data folder.
 * A later image provider adds one field here and one module under providers/.
 */
export const SECRET_FIELDS = [
  {
    id: "openrouter",
    env: "OPENROUTER_API_KEY",
    label: "OpenRouter API Key",
    hint: "Pays for generation and culling. It stays on this computer.",
  },
  {
    id: "photokeyworder",
    env: "PHOTOKEYWORDER_API_TOKEN",
    label: "PhotoKeyworder API key",
    hint: "Required. Kept images are saved only after keywording.",
  },
] as const;

export type SecretFieldId = (typeof SECRET_FIELDS)[number]["id"];
