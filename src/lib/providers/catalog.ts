import { MIDJOURNEY_MODEL, MODELS } from "../models";
import type { StockModel } from "../models";
import type { SecretFieldId } from "../secret-fields";

export type ImageCatalogEntry = {
  id: string;
  label: string;
  secretField?: SecretFieldId;
  models: readonly StockModel[];
};

/** Client-safe list. Generation lives in the provider modules, not here. */
export const imageCatalog: readonly ImageCatalogEntry[] = [
  {
    id: "openrouter",
    label: "OpenRouter",
    secretField: "openrouter",
    models: MODELS,
  },
  {
    id: "midjourney",
    label: "Midjourney",
    models: [MIDJOURNEY_MODEL],
  },
];
