/**
 * Local keys saved in the OS user-data folder.
 * A later image provider adds one field here and one module under providers/.
 */
export const SECRET_FIELDS = [
  {
    id: "openrouter",
    env: "OPENROUTER_API_KEY",
    label: "Chiave OpenRouter",
    hint: "Paga la generazione e la cernita. Resta su questo computer.",
  },
  {
    id: "photokeyworder",
    env: "PHOTOKEYWORDER_API_TOKEN",
    label: "Token PhotoKeyworder",
    hint: "Obbligatorio. Le tenute si scaricano solo dopo il keywording.",
  },
] as const;

export type SecretFieldId = (typeof SECRET_FIELDS)[number]["id"];
