import { Pipeline, parsePipeline } from "./pipeline";

interface WorkspaceState {
  get(key: string): unknown;
  update(key: string, value: unknown): PromiseLike<void>;
}

export class PipelineStore {
  constructor(private readonly state: WorkspaceState) {}

  load(uri: string, sheet: string): Pipeline | undefined {
    const value = this.state.get(this.key(uri, sheet));
    return value === undefined ? undefined : parsePipeline(value);
  }

  async save(uri: string, sheet: string, pipeline: Pipeline): Promise<void> {
    await this.state.update(this.key(uri, sheet), parsePipeline(pipeline));
  }

  private key(uri: string, sheet: string): string {
    return `processing:${JSON.stringify([uri, sheet])}`;
  }
}
