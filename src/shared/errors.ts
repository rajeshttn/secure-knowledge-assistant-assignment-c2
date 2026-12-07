export class AppError extends Error {
  constructor(
    message: string,
    public readonly status: number = 500,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export class ProviderCapabilityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProviderCapabilityError';
  }
}

export class EmbeddingModelMismatchError extends Error {
  constructor(configured: string, stored: string) {
    super(
      `Embedding model mismatch: configured "${configured}" but the index was built with "${stored}". ` +
        'Run "npm run ingest -- --force" to rebuild the index.',
    );
    this.name = 'EmbeddingModelMismatchError';
  }
}
