/** The error of a call that throws, or of a promise that rejects. */
export async function failureOf(
  call: () => Promise<unknown> | unknown,
): Promise<Error> {
  try {
    await call();
  } catch (error) {
    return error as Error;
  }
  throw new Error('expected the call to fail');
}
