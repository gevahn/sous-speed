export class BluetoothTimeout extends Error {
  constructor(readonly stage: string) {
    super(stage + " timed out");
  }
}
export async function timed<T>(
  name: string,
  operation: Promise<T>,
  ms = 12000,
): Promise<T> {
  let timer: number | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = window.setTimeout(() => reject(new BluetoothTimeout(name)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
