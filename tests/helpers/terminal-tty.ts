export async function withTerminalTty<T>(
  input: boolean,
  output: boolean,
  action: () => T | Promise<T>,
): Promise<T> {
  const streams = [process.stdin, process.stdout];
  const originals = streams.map((stream) => Object.getOwnPropertyDescriptor(stream, 'isTTY'));
  try {
    streams.forEach((stream, index) =>
      Object.defineProperty(stream, 'isTTY', {
        value: index === 0 ? input : output,
        configurable: originals[index]?.configurable ?? true,
        writable: originals[index]?.writable ?? true,
      }),
    );
    return await action();
  } finally {
    streams.forEach((stream, index) => {
      const original = originals[index];
      if (original) Object.defineProperty(stream, 'isTTY', original);
      else Reflect.deleteProperty(stream, 'isTTY');
    });
  }
}
