/** Live only while upscaleToAgency is in progress. Generation never sets this. */
export type UpscaleRun = {
  done: number;
  total: number;
};

const runs = new Map<string, UpscaleRun>();

export function beginUpscale(jobId: string, done: number, total: number): void {
  if (!Number.isInteger(done) || !Number.isInteger(total) || total < 1 || done < 0) return;
  runs.set(jobId, { done: Math.min(done, total), total });
}

export function endUpscale(jobId: string): void {
  runs.delete(jobId);
}

export function currentUpscale(jobId: string): UpscaleRun | null {
  return runs.get(jobId) ?? null;
}
