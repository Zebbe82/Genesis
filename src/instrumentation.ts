export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { loadSecretsIntoEnv } = await import("./lib/secrets");
    loadSecretsIntoEnv();
    const { resumeInterruptedJobs } = await import("./lib/runner");
    resumeInterruptedJobs();
  }
}
