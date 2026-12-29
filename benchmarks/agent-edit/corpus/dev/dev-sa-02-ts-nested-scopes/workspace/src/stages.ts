export function createPipeline() {
  const transform = (x: number): number => x + 1;
  const runPrimary = (values: readonly number[]): number[] => values.map(transform);

  function createFallbackStage() {
    const transform = (x: number): number => x + 1;
    return (values: readonly number[]): number[] => values.map(transform);
  }

  return {
    runPrimary,
    runFallback: createFallbackStage(),
  };
}
