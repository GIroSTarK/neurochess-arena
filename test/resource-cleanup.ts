export async function attemptCleanup(
  steps: readonly { name: string; close(): unknown }[],
): Promise<readonly string[]> {
  const failed: string[] = [];

  for (const step of steps) {
    try {
      await step.close();
    } catch {
      failed.push(step.name);
    }
  }

  return failed;
}
