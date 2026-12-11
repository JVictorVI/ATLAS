import {
  AtlasConfigSchema,
  AtlasModelConfig,
} from "../interfaces/AtlasConfigTypes";
import { AtlasConfigRepository } from "../repository/AtlasConfigRepository";
import { validateLocalContextWindow } from "./AtlasLocalModelDefaults";

export class AtlasModelRegistryService {
  constructor(private readonly repository: AtlasConfigRepository) {}

  public getAllModels(): Record<string, AtlasModelConfig> {
    return this.repository.load().llms.localModels;
  }

  public getLocalModel(modelId: string): AtlasModelConfig | null {
    const config = this.repository.load();
    return Object.prototype.hasOwnProperty.call(config.llms.localModels, modelId)
      ? config.llms.localModels[modelId] ?? null
      : null;
  }

  public getLocalModels(): AtlasModelConfig[] {
    const config = this.repository.load();
    return Object.values(config.llms.localModels);
  }

  public upsertModel(model: AtlasModelConfig): AtlasConfigSchema {
    this.validateModelData(model);
    if (typeof model.id !== "string" || !model.id.trim()) {
      throw new Error("O identificador do modelo é inválido.");
    }

    const config = this.repository.load();
    const existing = Object.prototype.hasOwnProperty.call(config.llms.localModels, model.id)
      ? config.llms.localModels[model.id]
      : undefined;

    config.llms.localModels = {
      ...config.llms.localModels,
      [model.id]: {
        ...existing,
        ...model,
        parameters: {
          ...(existing?.parameters ?? {}),
          ...(model.parameters ?? {}),
        },
        metadata: {
          ...(existing?.metadata ?? {}),
          ...(model.metadata ?? {}),
          updatedAt: model.metadata?.updatedAt ?? new Date().toISOString(),
        },
        custom: {
          ...(existing?.custom ?? {}),
          ...(model.custom ?? {}),
        },
      },
    };

    config.updatedAt = new Date().toISOString();
    this.repository.save(config);
    return config;
  }

  public updateModel(
    modelId: string,
    partialData: Partial<AtlasModelConfig>,
  ): AtlasConfigSchema {
    this.validateModelData(partialData);

    const config = this.repository.load();
    const existing = Object.prototype.hasOwnProperty.call(config.llms.localModels, modelId)
      ? config.llms.localModels[modelId]
      : undefined;

    if (!existing) {
      throw new Error(`Modelo "${modelId}" não encontrado.`);
    }

    config.llms.localModels[modelId] = {
      ...existing,
      ...partialData,
      id: modelId,
      parameters: {
        ...existing.parameters,
        ...(partialData.parameters ?? {}),
      },
      metadata: {
        ...(existing.metadata ?? {}),
        ...(partialData.metadata ?? {}),
        updatedAt: new Date().toISOString(),
      },
      custom: {
        ...(existing.custom ?? {}),
        ...(partialData.custom ?? {}),
      },
    };

    config.updatedAt = new Date().toISOString();
    this.repository.save(config);
    return config;
  }

  public removeModel(modelId: string): AtlasConfigSchema {
    const config = this.repository.load();

    if (config.llms.selection.local.activeModelId === modelId) {
      config.llms.selection.local.activeModelId = null;
    }

    delete config.llms.localModels[modelId];

    config.updatedAt = new Date().toISOString();
    this.repository.save(config);
    return config;
  }

  private validateModelData(data: Partial<AtlasModelConfig>): void {
    if (typeof data !== "object" || data === null || Array.isArray(data)) {
      throw new Error("Os dados do modelo devem ser um objeto válido.");
    }

    for (const field of ["parameters", "metadata", "custom"] as const) {
      const value = data[field];
      if (value !== undefined && (typeof value !== "object" || value === null || Array.isArray(value))) {
        throw new Error(`O campo "${field}" do modelo deve ser um objeto válido.`);
      }
    }

    if (data.parameters?.contextWindow !== undefined) {
      validateLocalContextWindow(data.parameters.contextWindow);
    }
  }
}
